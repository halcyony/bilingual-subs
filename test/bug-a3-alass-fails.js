// When alass fails on a file (crash, panic, timeout), the file is aligned with
// the built-in aligner instead of being left at its own timing.
// Run: node test/bug-a3-alass-fails.js
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// A stand-in for alass: answers --version, crashes on any real work.
const dir = mkdtempSync(path.join(tmpdir(), 'fake-alass-'));
const bin = path.join(dir, 'alass');
writeFileSync(bin, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "alass 2.0.0"; exit 0; fi\necho "thread main panicked" >&2\nexit 101\n');
chmodSync(bin, 0o755);
process.env.ALASS_PATH = bin;
const { align, findAlass } = await import('../src/align.js');
assert.equal(findAlass(), bin, 'the stand-in is the aligner');

let seed = 3;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const english = [];
let t = 5000;
for (let i = 0; i < 200; i++) {
  const d = 1500 + Math.round(rnd() * 2500);
  english.push({ start: t, end: t + d, text: `line ${i}` });
  t += d + 1000 + Math.round(rnd() * 4000);
}
const chinese = english.map((c) => ({ start: c.start + 3200, end: c.end + 3200, text: '中文' }));

let r;
try {
  r = await align(english, chinese);
} catch (e) {
  assert.fail(`align gave up, the file would be used 3.2 s late: ${e.message.split('\n')[0]}`);
}
assert.ok(Math.abs(r.medianShiftMs + 3200) <= 150, `moved back: ${r.medianShiftMs}`);
assert.match(r.method, /fallback/);
console.log('ok - a failing alass falls back to the built-in aligner');
