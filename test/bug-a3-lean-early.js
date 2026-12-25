// The built-in aligner (used when alass is missing) must not move an in-sync
// file earlier just because the reference's lines stay on screen longer.
// Run: node test/bug-a3-lean-early.js
import assert from 'node:assert/strict';

process.env.ALASS_PATH = '/nonexistent/alass'; // the built-in aligner
const { align } = await import('../src/align.js');

let seed = 11;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const english = [];
let t = 5000;
for (let i = 0; i < 300; i++) {
  const d = 1500 + Math.round(rnd() * 2500);
  english.push({ start: t, end: t + d, text: `line ${i}` });
  t += d + 1500 + Math.round(rnd() * 4000);
}
// The same moments, each Chinese line shown 0.5 s less at both ends.
const chinese = english.map((c) => ({ start: c.start + 500, end: c.end - 500, text: '中文' }));

const r = await align(english, chinese, { useAlass: false });
assert.ok(Math.abs(r.medianShiftMs) <= 150, `not moved: median shift ${r.medianShiftMs} ms`);
assert.equal(r.timing.kind, 'in-sync');
console.log('ok - lines of different length are centred, not pulled early');
