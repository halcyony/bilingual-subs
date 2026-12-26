// Bug hunt, area 1: an element of unknown size that is followed by another
// element of unknown size (a Cluster, a SeekHead) must still end there.
// Run: node test/bug-a1-unknown-end.js
import assert from 'node:assert/strict';
import { makeMkv, read } from './make-mkv.js';
import { readMkv } from '../src/mkv.js';

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`ok - ${name}`);
  } catch (e) {
    console.log(`not ok - ${name}`);
    console.log(e);
    process.exitCode = 1;
  }
}

// A file of about 15 MB: 100 lines of 150 kB each, a cluster every 5 s.
const events = [];
for (let i = 0; i < 100; i++) events.push({ track: 2, startMs: 1000 + i * 5000, endMs: 3000 + i * 5000, data: 'y'.repeat(150_000) });
const base = { tracks: [{ n: 2, language: 'eng' }], events, durationMs: 510_000 };
const expected = events.map((e) => [e.startMs, e.endMs]);

await test('Tracks of unknown size before Clusters of unknown size: times read, without reading the video', async () => {
  const made = makeMkv({ ...base, unknown: ['tracks', 'cluster'] });
  const result = await readMkv(read(made.buffer), made.buffer.length);
  assert.equal(result.tracks.length, 1);
  assert.deepEqual(result.tracks[0].events.map((e) => [e.startMs, e.endMs]), expected);
  assert.ok(result.bytes < 2_000_000, `${result.bytes} bytes read of ${made.buffer.length}`);
});

await test('an index of unknown size followed by a SeekHead of unknown size is read whole', async () => {
  const made = makeMkv({ ...base, unknown: ['seekHead', 'cues'], secondSeekHead: true });
  const result = await readMkv(read(made.buffer), made.buffer.length);
  assert.deepEqual(result.tracks[0].events.map((e) => [e.startMs, e.endMs]), expected);
});

console.log(`${passed} passed`);
