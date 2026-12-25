// Checks for reading an MP4's length and frame rate (src/mp4.js), with files
// written here by hand. Run: node test/mp4.js
import assert from 'node:assert/strict';
import { readMp4 } from '../src/mp4.js';

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};

const u32 = (...n) => Buffer.concat(n.map((v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v); return b; }));
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
const box = (type, ...parts) => {
  const data = Buffer.concat(parts);
  return Buffer.concat([u32(data.length + 8), Buffer.from(type, 'latin1'), data]);
};
const wideBox = (type, data) => Buffer.concat([u32(1), Buffer.from(type, 'latin1'), u64(data.length + 16), data]);
// mvhd and mdhd start alike.
const header = (type, scale, ticks, version = 0) => box(type, version
  ? Buffer.concat([Buffer.from([1, 0, 0, 0]), u64(0), u64(0), u32(scale), u64(ticks), Buffer.alloc(8)])
  : Buffer.concat([u32(0, 0, 0, scale, ticks), Buffer.alloc(8)]));
const trak = (kind, scale, entries, { version = 0, ticks } = {}) => box('trak', box('tkhd', Buffer.alloc(84)), box('mdia',
  header('mdhd', scale, ticks ?? entries.reduce((s, [n, d]) => s + n * d, 0), version),
  box('hdlr', u32(0, 0), Buffer.from(kind), Buffer.alloc(13)),
  box('minf', box('stbl', box('stsd', Buffer.alloc(100)), box('stts', u32(0, entries.length, ...entries.flat())), box('stsz', Buffer.alloc(200_000))))));

const FILM = [[129_600, 1001]]; // 5,405,400 ms at 24000/1001
const sound = trak('soun', 48_000, [[10, 1024]]);
const moov = ({ entries = FILM, scale = 24_000, movieMs = 5_407_000, version = 0, extra = [], first = [] } = {}) =>
  box('moov', header('mvhd', 1000, movieMs, version), ...first, trak('vide', scale, entries, { version }), sound, ...extra);
const ftyp = box('ftyp', Buffer.from('isom'), u32(0));
const mdat = box('mdat', Buffer.alloc(300_000, 7));

const reading = (buffer) => {
  const fn = async (offset, length) => {
    assert.equal(fn.running, false, 'one read at a time');
    fn.running = true;
    await null;
    fn.running = false;
    fn.calls.push({ offset, length });
    return buffer.subarray(offset, offset + length);
  };
  fn.running = false;
  fn.calls = [];
  return fn;
};
const of = (buffer, options) => readMp4(reading(buffer), buffer.length, options);
const values = ({ fps, durationMs, videoMs }) => ({ fps, durationMs, videoMs });
const NOTHING = { fps: null, durationMs: null, videoMs: null };
const GOOD = { fps: 23.976, durationMs: 5_407_000, videoMs: 5_405_400 };

await test('moov first: film length, video length, 23.976; a few small reads', async () => {
  const file = Buffer.concat([ftyp, moov(), mdat]);
  const read = reading(file);
  const got = await readMp4(read, file.length);
  assert.deepEqual(values(got), GOOD);
  assert.deepEqual(got.tracks, []);
  assert.ok(got.bytes < 200_000, String(got.bytes));
  assert.equal(got.bytes, read.calls.reduce((s, c) => s + Math.min(c.length, file.length - c.offset), 0));
});

await test('moov last, after an mdat that is skipped by its size', async () => {
  const file = Buffer.concat([ftyp, mdat, moov()]);
  const read = reading(file);
  assert.deepEqual(values(await readMp4(read, file.length)), GOOD);
  assert.ok(read.calls.every((c) => c.offset === 0 || c.offset >= ftyp.length + mdat.length), JSON.stringify(read.calls));
});

await test('64-bit mdat size, 64-bit moov size and version 1 headers', async () => {
  const big = wideBox('mdat', Buffer.alloc(300_000));
  assert.deepEqual(values(await of(Buffer.concat([ftyp, big, moov({ version: 1 })]))), GOOD);
  assert.deepEqual(values(await of(Buffer.concat([ftyp, big, wideBox('moov', moov().subarray(8))]))), GOOD);
});

await test('24 and 23.976 stay apart; 25, 29.97 and another rate; an audio track first', async () => {
  for (const [scale, delta, fps] of [[24_000, 1000, 24], [24_000, 1001, 23.976], [25, 1, 25], [30_000, 1001, 29.97], [50, 1, 50], [90_000, 6000, 15]]) {
    const got = await of(Buffer.concat([ftyp, moov({ scale, entries: [[1000, delta]] })]));
    assert.equal(got.fps, fps, `${scale}/${delta}`);
  }
  const got = await of(Buffer.concat([ftyp, moov({ first: [sound], entries: [[100, 1001], [100, 1001]] })]));
  assert.equal(got.fps, 23.976);
});

await test('not an MP4: null', async () => {
  for (const buffer of [Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 1]), Buffer.from('mp4 data'), Buffer.alloc(100), Buffer.alloc(3), Buffer.alloc(0)]) {
    assert.equal(await of(buffer), null);
  }
});

await test('damaged or cut short: null fields, no throw', async () => {
  const good = Buffer.concat([ftyp, moov()]);
  const without = (buffer) => of(buffer).then((r) => values(r));
  assert.deepEqual(await without(Buffer.concat([ftyp, mdat])), NOTHING, 'no moov');
  assert.deepEqual(await without(good.subarray(0, good.length - 100)), NOTHING, 'moov cut short');
  assert.deepEqual(await without(Buffer.concat([ftyp, mdat.subarray(0, 1000)])), NOTHING, 'mdat cut short');
  assert.deepEqual(await without(Buffer.concat([ftyp, box('moov', u32(3), Buffer.from('junk'))])), NOTHING, 'a box smaller than its header');
  assert.deepEqual(await without(Buffer.concat([ftyp, box('moov', header('mvhd', 1000, 5000), u32(9999), Buffer.from('trak'))])), NOTHING, 'a box larger than its parent');
  assert.deepEqual(await without(Buffer.concat([ftyp, u32(1), Buffer.from('mdat'), u64(2n ** 63n)])), NOTHING, 'an absurd size');
  // Every cut and every flipped byte of the start ends, without a throw.
  for (let cut = 0; cut < 800; cut++) await of(good.subarray(0, cut));
  for (let i = 0; i < 800; i++) {
    const bad = Buffer.from(good.subarray(0, 100_000));
    bad[i] ^= 0xff;
    await of(bad);
  }
});

await test('never a guess: unknown length, empty or impossible tables, fragmented', async () => {
  let got = await of(Buffer.concat([ftyp, moov({ movieMs: 0xffffffff })]));
  assert.deepEqual(values(got), { ...GOOD, durationMs: null });
  got = await of(Buffer.concat([ftyp, moov({ entries: [] })]));
  assert.deepEqual(values(got), { ...NOTHING, durationMs: 5_407_000 });
  const lying = moov();
  lying.writeUInt32BE(1000, lying.indexOf('stts') + 8);
  assert.equal((await of(Buffer.concat([ftyp, lying]))).fps, null);
  assert.deepEqual(values(await of(Buffer.concat([ftyp, moov({ extra: [box('mvex', Buffer.alloc(8))] })]))), NOTHING);
});

await test('no more than maxBytes; an error from read is passed on', async () => {
  const file = Buffer.concat([ftyp, mdat, moov()]);
  const got = await of(file, { maxBytes: 40 });
  assert.ok(got.bytes <= 40);
  assert.deepEqual(values(got), NOTHING);
  const error = Object.assign(new Error('refused'), { status: 429 });
  let calls = 0;
  await assert.rejects(readMp4(async (o, l) => {
    if (calls++) throw error;
    return file.subarray(o, o + l);
  }, file.length), (e) => e === error);
});

console.log(`${passed} passed`);
