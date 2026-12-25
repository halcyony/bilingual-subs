// A download whose cache entry was never finished (the server stopped, or the
// disk filled up, between its files and its index) has no index.json. It must
// still be removed by housekeeping once old, or it stays on disk forever.
// Temp folders only. Run: node test/bug-a6-cache-unfinished.js
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-a6-cache-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');

const { housekeeping } = await import('../src/housekeeping.js');
const DAY = 24 * 3600 * 1000;
const age = (p, days) => {
  const t = new Date(Date.now() - days * DAY);
  utimesSync(p, t, t);
};

// Unfinished 90 days ago: a large file, no index.
const unfinished = path.join(process.env.CACHE_DIR, 'aaaaaaaaaaaaaaaa');
mkdirSync(unfinished, { recursive: true });
writeFileSync(path.join(unfinished, '0.bin'), Buffer.alloc(100000, 1));
age(path.join(unfinished, '0.bin'), 90);
age(unfinished, 90);
// Being written right now: no index yet, must stay.
const writing = path.join(process.env.CACHE_DIR, 'bbbbbbbbbbbbbbbb');
mkdirSync(writing, { recursive: true });
writeFileSync(path.join(writing, '0.bin'), 'x');

await housekeeping();
assert.equal(existsSync(writing), true, 'an entry being written is left alone');
assert.equal(existsSync(unfinished), false, 'an unfinished entry 90 days old is still on disk');
console.log('ok - an old cache entry without an index is removed');
