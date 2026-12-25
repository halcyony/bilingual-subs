// Checks for reading an MKV's subtitle tracks and times (src/mkv.js).
// Run: node test/mkv.js
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { makeMkv, read, element, uintElement, stringElement } from './make-mkv.js';
import { readMkv } from '../src/mkv.js';

const parse = async (made, options, size) => {
  const reader = read(made.buffer);
  const result = await readMkv(reader, size ?? made.buffer.length, options);
  return { result, calls: reader.calls };
};
const track = (result, n) => result.tracks.find((t) => t.n === n);
const times = (t) => t.events.map((e) => [e.startMs, e.endMs]);

const TRACKS = [
  { n: 2, language: 'eng', name: 'English (SDH)' },
  { n: 3, codec: 'S_HDMV/PGS', language: 'chi' },
];
const EVENTS = [
  { track: 2, startMs: 1000, endMs: 3000, data: 'Line one' },
  { track: 3, startMs: 1200, endMs: null, data: 'show' },
  { track: 3, startMs: 3200, endMs: null, data: 'clear' },
  { track: 2, startMs: 12_500, endMs: 14_000, data: 'Line two' },
];
const BASE = { tracks: TRACKS, events: EVENTS };

// The ordinary file: tracks, times and positions that point at the blocks.
{
  const made = makeMkv(BASE);
  const { result, calls } = await parse(made);
  assert.equal(result.fps, 23.976);
  assert.equal(result.durationMs, 60_000);
  assert.deepEqual(result.tracks.map((t) => t.n), [2, 3], 'subtitle tracks only');
  const { events, ...en } = track(result, 2);
  assert.deepEqual(en, { n: 2, codec: 'S_TEXT/UTF8', kind: 'text', lang: 'en', name: 'English (SDH)', forced: false, sdh: true, zlib: false, strip: null });
  assert.deepEqual(times(track(result, 2)), [[1000, 3000], [12_500, 14_000]]);
  assert.deepEqual(times(track(result, 3)), [[1200, null], [3200, null]]);
  assert.equal(track(result, 3).kind, 'picture');
  assert.equal(track(result, 3).lang, 'zh');
  for (const t of result.tracks) {
    for (const e of t.events) {
      const block = made.blocks.find((b) => b.track === t.n && b.startMs === e.startMs);
      assert.equal(e.clusterPos, block.clusterPos);
      assert.equal(e.relPos, block.relPos);
      const at = made.clusters.find((c) => c.pos === e.clusterPos).dataStart + e.relPos;
      assert.equal(made.buffer[at], 0xa0, 'the position is that of a block group');
    }
  }
  assert.equal(result.bytes, made.buffer.length);
  assert.equal(calls.length, 1, 'a small file takes one read');
}

// Everything after the first read is found through the SeekHead, and only that is read.
for (const options of [{}, { late: ['info', 'tracks'] }, { secondSeekHead: true }, { late: ['info', 'tracks'], secondSeekHead: true }]) {
  const made = makeMkv({ ...BASE, ...options, padding: 900_000, scale: 500_000 });
  const { result, calls } = await parse(made);
  const what = JSON.stringify(options);
  assert.equal(result.durationMs, 60_000, what);
  assert.equal(result.fps, 23.976, what);
  assert.deepEqual(times(track(result, 2)), [[1000, 3000], [12_500, 14_000]], what);
  assert.ok(result.bytes < 900_000, `${what}: ${result.bytes} bytes`);
  assert.equal(result.bytes, calls.reduce((sum, c) => sum + Math.min(c.length, made.buffer.length - c.offset), 0), what);
}

// Unknown sizes.
for (const unknown of [['segment'], ['cues'], ['tracks', 'info', 'seekHead'], ['segment', 'cluster', 'cues']]) {
  for (const padding of [0, 900_000]) {
    const { result } = await parse(makeMkv({ ...BASE, unknown, padding }));
    assert.equal(result.durationMs, 60_000, `${unknown} ${padding}`);
    assert.deepEqual(times(track(result, 2)), [[1000, 3000], [12_500, 14_000]], `${unknown} ${padding}`);
  }
}

// No SeekHead: what is in the first read is still found.
assert.equal((await parse(makeMkv({ ...BASE, seekHead: false }))).result.tracks[0].events.length, 2);
{
  const { result } = await parse(makeMkv({ ...BASE, seekHead: false, padding: 900_000 }));
  assert.equal(result.tracks.length, 2);
  assert.deepEqual(result.tracks[0].events, [], 'an index nothing points to is not searched for');
}

// No index, or an index of the video only.
for (const options of [{ cues: false }, { indexSubtitles: false }]) {
  const { result } = await parse(makeMkv({ ...BASE, ...options }));
  assert.equal(result.tracks.length, 2);
  assert.deepEqual(result.tracks.map((t) => t.events), [[], []]);
}
assert.equal((await parse(makeMkv({ ...BASE, relative: false }))).result.tracks[0].events[0].relPos, null);

// Languages, names, flags and encodings.
{
  const cases = [
    [{}, 'en'],
    [{ language: 'eng', ietf: 'zh-Hant' }, 'zh'],
    [{ language: 'chi', ietf: 'en-US' }, 'en'],
    [{ language: 'zho' }, 'zh'],
    [{ language: 'yue' }, 'zh'],
    [{ name: '简体' }, 'zh'],
    [{ language: 'und', name: '繁體' }, 'zh'],
    [{ name: 'Chinese' }, 'zh'],
    [{ name: '中英双语' }, 'zh'],
    [{ name: 'English (Chinese parts)' }, 'en'],
    [{ language: 'fre' }, 'fre'],
    [{ language: 'und' }, null],
  ];
  const { result } = await parse(makeMkv({ tracks: cases.map(([t], i) => ({ n: i + 2, ...t })) }));
  assert.deepEqual(result.tracks.map((t) => t.lang), cases.map(([, lang]) => lang));
}
{
  const strip = Buffer.from([0x50, 0x47]);
  const made = makeMkv({
    tracks: [
      { n: 2, forced: true },
      { n: 3, name: 'Signs & Songs' },
      { n: 4, name: 'Forced', sdh: true },
      { n: 5, zlib: true },
      { n: 6, strip },
      { n: 7, encodings: [{ type: 1 }] },
      { n: 8, encodings: [{ algo: 1 }] },
      { n: 9, encodings: [{ algo: 0, scope: 2 }] },
      { n: 10, codec: 'S_KATE' },
      { n: 11, type: 2, codec: 'A_AAC' },
      { n: 12, codec: 'S_VOBSUB' },
      { n: 13, codec: 'S_TEXT/ASS' },
    ],
    events: [{ track: 5, startMs: 0, endMs: 1000, data: 'packed' }],
  });
  const { result } = await parse(made);
  assert.deepEqual(result.tracks.map((t) => t.n), [2, 3, 4, 5, 6, 9, 12, 13], 'unreadable and unknown kinds are left out');
  assert.deepEqual(result.tracks.map((t) => t.forced), [true, true, true, false, false, false, false, false]);
  assert.equal(track(result, 4).sdh, true);
  assert.equal(track(result, 5).zlib, true);
  assert.equal(inflateSync(made.blocks[0].data).toString(), 'packed');
  assert.deepEqual(track(result, 6).strip, strip);
  assert.equal(track(result, 9).zlib, false, 'only the private data is packed');
  assert.equal(track(result, 12).kind, 'picture');
  assert.equal(track(result, 13).kind, 'text');
}

// Frame rates.
for (const [ns, fps] of [[41_666_667, 24], [41_708_000, 23.976], [40_000_000, 25], [33_366_667, 29.97], [16_683_333, 59.94], [0, null]]) {
  assert.equal((await parse(makeMkv({ video: { defaultDuration: ns } }))).result.fps, fps, `${ns}`);
}
assert.equal((await parse(makeMkv({ video: null, durationMs: null }))).result.fps, null);
assert.equal((await parse(makeMkv({ durationMs: null }))).result.durationMs, null);

// Not Matroska.
for (const buffer of [Buffer.alloc(0), Buffer.from('1\n00:00:01,000 --> 00:00:02,000\n'), Buffer.alloc(100_000), makeMkv({ docType: 'other' }).buffer]) {
  assert.equal(await readMkv(read(buffer), buffer.length), null);
}
assert.ok(await readMkv(read(makeMkv({ docType: 'webm' }).buffer), 1e6));

// maxBytes holds, and an index that does not fit is left out whole.
{
  const made = makeMkv({ ...BASE, padding: 900_000 });
  const { result, calls } = await parse(made, { maxBytes: 700_100 });
  assert.equal(result.tracks.length, 2);
  assert.deepEqual(result.tracks.map((t) => t.events), [[], []]);
  assert.ok(result.bytes <= 700_100);
  assert.ok(calls.reduce((sum, c) => sum + c.length, 0) <= 700_100);
}
// A large index is read in two goes, once each.
{
  const events = Array.from({ length: 4000 }, (_, i) => ({ track: 2, startMs: i * 1000, endMs: i * 1000 + 500 }));
  const made = makeMkv({ tracks: TRACKS, events, padding: 900_000, durationMs: 4_000_000 });
  const { result, calls } = await parse(made);
  assert.equal(result.tracks[0].events.length, 4000);
  assert.equal(calls.length, 3);
}
// A size in the file that is far too big is never asked for.
{
  const huge = Buffer.from([0x1c, 0x53, 0xbb, 0x6b, 0x01, 0x00, 0x00, 0xff, 0x00, 0x00, 0x00, 0x00]);
  const made = makeMkv({ ...BASE, padding: 900_000 });
  const at = made.buffer.lastIndexOf(Buffer.from([0x1c, 0x53, 0xbb, 0x6b]));
  huge.copy(made.buffer, at);
  const { result, calls } = await parse(made, {}, 2 ** 42);
  assert.deepEqual(result.tracks.map((t) => t.events), [[], []]);
  assert.ok(calls.every((c) => c.length <= 12_000_000));
}

// Broken data: a cut file, a file that lies about its size, damaged bytes. Never throws, always ends.
{
  const whole = makeMkv(BASE).buffer;
  for (let length = 0; length < whole.length; length++) {
    const cut = whole.subarray(0, length);
    const result = await readMkv(read(cut), cut.length);
    await readMkv(read(cut), whole.length);
    // Half an index is no index.
    for (const t of result?.tracks ?? []) assert.ok(t.events.length === 0 || t.events.length === 2, `cut at ${length}`);
  }
  let seed = 1;
  const random = (n) => { seed = (seed * 48_271) % 2_147_483_647; return seed % n; };
  for (const options of [BASE, { ...BASE, unknown: ['segment', 'cluster', 'cues', 'tracks'] }, { ...BASE, secondSeekHead: true }]) {
    const original = makeMkv(options).buffer;
    for (let round = 0; round < 3000; round++) {
      const buffer = Buffer.from(original);
      for (let i = random(6); i >= 0; i--) buffer[random(buffer.length)] = [0, 0xff, 0x01, random(256)][random(4)];
      await readMkv(read(buffer), buffer.length);
    }
  }
}
// A SeekHead that points at itself and at another that points back.
{
  const seek = (at) => element(0x114d9b74, [element(0x4dbb, [element(0x53ab, Buffer.from([0x11, 0x4d, 0x9b, 0x74])), uintElement(0x53ac, at)])]);
  const first = seek(seek(0).length);
  const buffer = Buffer.concat([
    element(0x1a45dfa3, stringElement(0x4282, 'matroska')),
    element(0x18538067, Buffer.concat([first, seek(0)])),
  ]);
  const reader = read(buffer);
  assert.deepEqual((await readMkv(reader, buffer.length)).tracks, []);
}

// An error from `read` reaches the caller.
await assert.rejects(readMkv(async () => { throw new Error('HTTP 429'); }, 1000), /429/);

console.log('mkv: all checks passed');
