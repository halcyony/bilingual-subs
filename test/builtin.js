// Reading a built-in text subtitle (src/builtin.js), on a small MKV-like file
// in memory and tracks built by hand. The lines are made up. No network.
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { readText, usable } from '../src/builtin.js';

// --- a tiny writer of clusters ---

const num = (value, width) => {
  const out = Buffer.alloc(width);
  for (let i = width - 1; i >= 0; i--) {
    out[i] = value % 256;
    value = Math.floor(value / 256);
  }
  return out;
};
const size = (n, width = 4) => {
  const out = num(n, width);
  out[0] |= 0x80 >> (width - 1);
  return out;
};
const el = (id, body, width) => Buffer.concat([num(id, Math.ceil(id.toString(16).length / 2)), size(body.length, width), body]);
const block = (track, rel, data, flags = 0x80) => {
  const time = Buffer.alloc(2);
  time.writeInt16BE(rel);
  return Buffer.concat([Buffer.from([0x80 | track]), time, Buffer.from([flags]), data]);
};

// `clusters`: [{ time, width, crc, lines: [{ rel, data, gap, group, duration, flags }] }].
// `gap` puts a picture block of that size before the line. Returns the file
// and the events of track 3, with relPos as an index would give it.
function mkv(clusters) {
  const parts = [Buffer.alloc(100, 0xec)];
  const events = [];
  let at = 100;
  for (const { time, width = 8, crc = false, lines } of clusters) {
    const inside = [];
    let pos = 0;
    const add = (b) => {
      inside.push(b);
      pos += b.length;
    };
    if (crc) add(el(0xbf, Buffer.alloc(4), 1));
    add(el(0xe7, num(time, 4), 1));
    const here = [];
    for (const { rel, data, gap, group, duration, flags, track = 3 } of lines) {
      if (gap) add(el(0xa3, block(1, rel, Buffer.alloc(gap, 0x55))));
      here.push({ startMs: time + rel, relPos: pos });
      if (group) {
        const inner = [el(0xa1, block(track, rel, data, 0))];
        if (duration) inner.push(el(0x9b, num(duration, 2), 1));
        add(el(0xa0, Buffer.concat(inner)));
      } else {
        add(el(0xa3, block(track, rel, data, flags)));
      }
    }
    const cluster = el(0x1f43b675, Buffer.concat(inside), width);
    for (const e of here) events.push({ ...e, endMs: e.startMs + 1500, clusterPos: at });
    parts.push(cluster);
    at += cluster.length;
  }
  return { file: Buffer.concat(parts), events };
}

const track = (events, more = {}) => ({ n: 3, codec: 'S_TEXT/UTF8', kind: 'text', lang: 'en', name: '', forced: false, sdh: false, zlib: false, strip: null, events, ...more });

// A `read` over the file that notes what was asked, and can be made to fail.
function reader(file, { fail, cut, delayMs = 0 } = {}) {
  const calls = [];
  let open = 0;
  const read = async (offset, length) => {
    calls.push({ offset, length, at: Date.now() });
    const n = calls.length;
    open++;
    read.most = Math.max(read.most, open);
    try {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      const error = fail?.(n, offset, length);
      if (error) throw error;
      const out = file.subarray(offset, offset + length);
      return cut ? out.subarray(0, cut(n, offset, out.length)) : out;
    } finally {
      open--;
    }
  };
  read.most = 0;
  read.calls = calls;
  return read;
}
const refusal = (status) => Object.assign(new Error('http://private.example/secret'), { status });

const WORDS = ['What do you want to do now?', 'I think we should go.', 'You know that is not right.', 'Get out of here, all of you.'];
const line = (i) => `${WORDS[i % WORDS.length]} ${i}`;
// `n` clusters, `per` lines each, `apart` ms between lines.
function film(n, per, { apart = 2000, gap = 0, text = line, ...more } = {}) {
  return mkv(Array.from({ length: n }, (_, c) => ({
    time: c * per * apart,
    ...more,
    lines: Array.from({ length: per }, (_, i) => ({ rel: i * apart, data: Buffer.from(text(c * per + i)), gap })),
  })));
}
const texts = (r) => r.cues.map((c) => c.text);
const run = (read, t, opts) => readText(read, t, { paceMs: 0, ...opts });

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('reads every line, whatever the length of the cluster header', async () => {
  for (const [width, crc] of [[8, false], [2, false], [4, true]]) {
    const { file, events } = film(3, 4, { width, crc });
    const r = await run(reader(file), track(events));
    assert.deepEqual(texts(r), Array.from({ length: 12 }, (_, i) => line(i)));
    assert.deepEqual([r.cues[1].start, r.cues[1].end, r.complete, r.missing], [2000, 3500, true, 0]);
  }
});

test('lines close together share a request; lines far apart get about 2 kB each', async () => {
  const near = film(2, 5);
  const a = reader(near.file);
  await run(a, track(near.events));
  assert.equal(a.calls.length, 3); // cluster head, first block, all ten lines
  const far = film(1, 4, { gap: 70_000 });
  const b = reader(far.file);
  const r = await run(b, track(far.events));
  assert.equal(r.cues.length, 4);
  assert.equal(b.calls.length, 6);
  assert.ok(b.calls.slice(2).every((c) => c.length === 2048 + 7));
});

test('headers of different lengths in one file cost no extra requests', async () => {
  for (const [widths, gap] of [[[8, 1, 3, 4], 0], [[1, 8, 2, 5], 0], [[8, 1, 3, 4], 70_000]]) {
    const { file, events } = mkv(widths.map((width, c) => ({ time: c * 10_000, width, lines: [{ rel: 0, data: Buffer.from(line(c)), gap }] })));
    const read = reader(file);
    const r = await run(read, track(events));
    assert.deepEqual([r.cues.length, r.missing], [4, 0]);
    assert.equal(read.calls.length, gap ? 6 : 3);
  }
});

test('a long block is read again whole; a short answer is made up for', async () => {
  const long = film(1, 2, { gap: 70_000, text: (i) => `${line(i)} ${'and so on '.repeat(400)}` });
  const a = reader(long.file);
  const r = await run(a, track(long.events));
  assert.deepEqual([r.cues.length, r.missing], [2, 0]);
  assert.ok(a.calls.some((c) => c.length > 4000));
  // The shared request comes back cut off: the rest are read on their own.
  const { file, events } = film(1, 6);
  const b = reader(file, { cut: (n, offset, have) => (n === 3 ? 60 : have) });
  const s = await run(b, track(events));
  assert.deepEqual([s.cues.length, s.missing], [6, 0]);
  // A file that really ends early.
  const c = await run(reader(file.subarray(0, file.length - 10)), track(events));
  assert.deepEqual([c.cues.length, c.missing, c.complete], [5, 1, true]);
});

test('a block of another track or time, a laced or garbled one, counts as missing', async () => {
  const { file, events } = mkv([{ time: 0, lines: [
    { rel: 0, data: Buffer.from(line(0)) },
    { rel: 2000, data: Buffer.from(line(1)), track: 2 },
    { rel: 4000, data: Buffer.from([0x68, 0xff, 0xfe]) },
    { rel: 6000, data: Buffer.from(line(3)), flags: 0x82 },
    { rel: 8000, data: Buffer.from('bad \ufffd text') },
    { rel: 10000, data: Buffer.from(line(5)) },
  ] }]);
  events[5] = { ...events[5], startMs: 90_000 };
  const r = await run(reader(file), track(events));
  assert.deepEqual(texts(r), [line(0)]);
  assert.equal(r.missing, 5);
});

test('BlockGroup, zlib, stripped headers and the end of a line', async () => {
  const groups = mkv([{ time: 1000, lines: [{ rel: 0, data: Buffer.from(line(0)), group: true, duration: 900 }, { rel: 2000, data: Buffer.from(line(1)), group: true }] }]);
  groups.events.forEach((e) => (e.endMs = null));
  const r = await run(reader(groups.file), track(groups.events));
  assert.deepEqual(r.cues.map((c) => [c.start, c.end]), [[1000, 1900], [3000, 7000]]);
  const packed = mkv([{ time: 0, lines: [{ rel: 0, data: deflateSync(line(0)) }] }]);
  assert.deepEqual(texts(await run(reader(packed.file), track(packed.events, { zlib: true }))), [line(0)]);
  const cut = mkv([{ time: 0, lines: [{ rel: 0, data: Buffer.from('you there?') }] }]);
  assert.deepEqual(texts(await run(reader(cut.file), track(cut.events, { strip: Buffer.from('Are ') }))), ['Are you there?']);
});

test('SRT, ASS and WebVTT are turned into plain text', async () => {
  const one = async (codec, datas) => {
    const { file, events } = mkv([{ time: 0, lines: datas.map((d, i) => ({ rel: i * 2000, data: Buffer.from(d) })) }]);
    const r = await run(reader(file), track(events, { codec }));
    assert.equal(r.missing, 0);
    return texts(r);
  };
  assert.deepEqual(await one('S_TEXT/UTF8', ['<i>Hello</i>\r\n{\\an8}there', '1984']), ['Hello\nthere', '1984']);
  assert.deepEqual(await one('S_TEXT/ASS', [
    '0,0,Default,,0,0,0,,{\\i1}Well, yes, no{\\i0}\\Nmaybe\\hso',
    '1,0,Signs,,0,0,0,,SHOP',
    '2,0,Default,,0,0,0,,{\\pos(10,10)}Exit',
    '3,1,Default,,0,0,0,fx,x',
    '4,0,OP-Romaji,,0,0,0,,la la',
    '5,0,Default,,0,0,0,,{\\k20}la{\\k20}la',
    '6,0,Default,,0,0,0,,{\\p1}m 0 0 l 1 1',
    '7,0,Top,,0,0,0,,Still here',
  ]), ['Well, yes, no\nmaybe so', 'Still here']);
  assert.deepEqual(await one('S_TEXT/WEBVTT', ['<v Ann>Tom &amp; I</v> <00:00:01.000>agree']), ['Tom & I agree']);
});

test('without a place in the cluster, blocks are walked by their headers', async () => {
  const { file, events } = mkv([{ time: 5000, lines: [
    { rel: 0, data: Buffer.from(line(0)) },
    { rel: 2000, data: Buffer.from(line(1)), gap: 200_000 },
    { rel: 4000, data: Buffer.from(line(2)), gap: 200_000, group: true },
  ] }]);
  events.forEach((e) => (e.relPos = null));
  const a = reader(file);
  const r = await run(a, track(events));
  assert.deepEqual([texts(r), r.missing, r.complete], [[line(0), line(1), line(2)], 0, true]);
  assert.equal(a.calls[0].length, 4096);
  assert.ok(a.calls.slice(1).every((c) => c.length <= 100), 'no picture data');
});

test('the walk gives up after 20 steps', async () => {
  const { file, events } = mkv([{ time: 0, lines: [
    ...Array.from({ length: 30 }, (_, i) => ({ rel: i, data: Buffer.alloc(5000), track: 1 })),
    { rel: 9000, data: Buffer.from(line(0)) },
  ] }]);
  const a = reader(file);
  const r = await run(a, track([{ ...events.at(-1), relPos: null }]));
  assert.deepEqual([r.cues.length, r.missing, a.calls.length], [0, 1, 21]);
});

test('at most two requests at a time, `paceMs` between starts', async () => {
  const { file, events } = film(1, 6, { gap: 70_000 });
  const a = reader(file, { delayMs: 60 });
  const r = await readText(a, track(events), { paceMs: 25 });
  assert.equal(r.cues.length, 6);
  assert.equal(a.most, 2);
  for (let i = 1; i < a.calls.length; i++) assert.ok(a.calls[i].at - a.calls[i - 1].at >= 20, 'paced');
});

test('a refusal is waited out: 30 s, then 2 min, then stop', async () => {
  const { file, events } = film(1, 6, { gap: 70_000 });
  const waits = [];
  const logs = [];
  const opts = { sleep: async (ms) => waits.push(ms), log: (m) => logs.push(m) };
  const once = await run(reader(file, { fail: (n) => n === 4 && refusal(429) }), track(events), opts);
  assert.deepEqual([once.cues.length, once.complete, waits], [6, true, [30_000]]);

  waits.length = 0;
  const a = reader(file, { fail: (n) => n >= 5 && refusal(503) });
  const r = await run(a, track(events), opts);
  assert.deepEqual(waits, [30_000, 120_000]);
  assert.equal(r.complete, false);
  assert.equal(r.cues.length + r.missing, 6);
  assert.ok(r.missing > 0 && r.cues.length > 0);
  assert.ok(a.calls.length <= 9, `stopped, ${a.calls.length} requests`);
  assert.ok(logs.length && !logs.join().includes('private'), 'no address in the log');

  // Taken up again: only the unread lines are asked for.
  const b = reader(file);
  const rest = await run(b, track(events), { have: r.cues });
  assert.deepEqual([rest.cues.length, rest.missing, rest.complete], [6, 0, true]);
  assert.deepEqual(texts(rest), Array.from({ length: 6 }, (_, i) => line(i)));
  assert.ok(b.calls.length <= r.missing + 2);
  const c = reader(file);
  await run(c, track(events), { have: rest.cues });
  assert.equal(c.calls.length, 0);
});

test('two lines at one time, one of them read: both are read again, none twice', async () => {
  const { file, events } = mkv([{ time: 0, lines: [{ rel: 0, data: Buffer.from(line(0)) }, { rel: 0, data: Buffer.from(line(1)) }] }]);
  const r = await run(reader(file), track(events), { have: [{ start: 0, end: 1500, text: line(0) }] });
  assert.deepEqual([texts(r).sort(), r.missing], [[line(0), line(1)].sort(), 0]);
});

test('three failures in a row stop it; it never throws', async () => {
  const { file, events } = film(1, 8, { gap: 70_000 });
  const a = reader(file, { fail: (n) => n > 2 && new Error('reset') });
  const r = await run(a, track(events));
  assert.deepEqual([r.complete, r.cues.length, r.missing], [false, 0, 8]);
  assert.ok(a.calls.length <= 6, `${a.calls.length} requests`);
  const dead = await run(reader(file, { fail: () => new Error('down') }), track(events));
  assert.deepEqual([dead.complete, dead.missing], [false, 8]);
  assert.equal((await run(reader(Buffer.alloc(10)), track(events))).missing, 8);
});

test('an abort ends it at once, also during a wait or a stuck request', async () => {
  const { file, events } = film(1, 4, { gap: 70_000 });
  for (const read of [reader(file, { fail: () => refusal(429) }), () => new Promise(() => {})]) {
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), 20);
    const r = await run(read, track(events), { signal: ctrl.signal });
    assert.deepEqual([r.complete, r.missing], [false, 4]);
  }
  const none = reader(file);
  await run(none, track(events), { signal: AbortSignal.abort() });
  assert.equal(none.calls.length, 0);
});

test('progress every 50 lines', async () => {
  const { file, events } = film(12, 10);
  const seen = [];
  await run(reader(file), track(events), { onProgress: (done, total) => seen.push([done, total]) });
  assert.deepEqual(seen, [[50, 120], [100, 120]]);
});

test('a picture track is not read', async () => {
  const read = reader(Buffer.alloc(0));
  const r = await run(read, track([{ startMs: 0, endMs: null, clusterPos: 0, relPos: 0 }], { kind: 'picture', codec: 'S_HDMV/PGS' }));
  assert.deepEqual([r.cues, r.complete, r.missing, read.calls.length], [[], false, 1, 0]);
});

test('usable: nearly all read, no long hole, the right language', async () => {
  const events = Array.from({ length: 200 }, (_, i) => ({ startMs: i * 4000 }));
  const cues = events.map((e, i) => ({ start: e.startMs, end: e.startMs + 1500, text: line(i) }));
  const t = track(events);
  assert.equal(usable({ cues, missing: 0 }, t), true);
  assert.equal(usable({ cues: cues.slice(6), missing: 6 }, t), true);
  assert.equal(usable({ cues: cues.slice(7), missing: 7 }, t), false);
  assert.equal(usable({ cues: [], missing: 0 }, t), false);
  assert.equal(usable({ cues, missing: 0 }, track(events, { lang: 'zh' })), false);
  assert.equal(usable({ cues, missing: 0 }, track(events, { lang: null })), false);
  // Made-up filler in Chinese characters, only to be told apart from English.
  const zh = cues.map((c) => ({ ...c, text: '我们在这里他们也在那里' }));
  assert.equal(usable({ cues: zh, missing: 0 }, track(events, { lang: 'zh' })), true);
  assert.equal(usable({ cues: zh, missing: 0 }, t), false);
  // Six unread lines, 6 minutes apart: a hole in the middle or at either end.
  for (const from of [0, 100, 194]) {
    const spread = events.map((e, i) => ({ startMs: e.startMs + (i > from + 5 ? 360_000 : i >= from ? (i - from) * 60_000 : 0) }));
    const read = spread.map((e, i) => ({ start: e.startMs, end: e.startMs + 1500, text: line(i) })).filter((_, i) => i < from || i > from + 5);
    assert.equal(usable({ cues: read, missing: 6 }, track(spread)), false, `hole from line ${from}`);
  }
  // A long silence with nothing unread in it is no hole.
  const quiet = events.map((e, i) => ({ startMs: e.startMs + (i >= 100 ? 600_000 : 0) }));
  const all = quiet.map((e, i) => ({ start: e.startMs, end: e.startMs + 1500, text: line(i) }));
  assert.equal(usable({ cues: all.slice(1), missing: 1 }, track(quiet)), true);
});

for (const [name, fn] of tests) {
  await Promise.race([
    fn(),
    new Promise((_, reject) => setTimeout(() => reject(new Error(`too slow: ${name}`)), 10_000).unref()),
  ]).catch((e) => {
    console.log(`FAIL ${name}`);
    throw e;
  });
  console.log(`ok ${name}`);
}
