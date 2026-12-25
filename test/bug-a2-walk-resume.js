// A resumed walk (no place inside the cluster) must not give a line the words
// of a neighbouring line that was already read. Made-up lines, no network.
import assert from 'node:assert/strict';
import { readText } from '../src/builtin.js';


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

const track = (events) => ({ n: 3, codec: 'S_TEXT/UTF8', kind: 'text', lang: 'en', name: '', forced: false, sdh: false, zlib: false, strip: null, events });
const read = (file) => async (offset, length) => file.subarray(offset, offset + length);

// Two lines 0.3 s apart in one cluster; the first was read by an earlier run.
const { file, events } = mkv([{ time: 5000, lines: [
  { rel: 0, data: Buffer.from('We should leave now.') },
  { rel: 300, data: Buffer.from('Not before the rain stops.'), gap: 5000 },
] }]);
events.forEach((e) => (e.relPos = null));
const have = [{ start: 5000, end: 6500, text: 'We should leave now.' }];
const r = await readText(read(file), track(events), { paceMs: 0, have });
assert.deepEqual(r.cues.map((c) => [c.start, c.text]), [[5000, 'We should leave now.'], [5300, 'Not before the rain stops.']]);
console.log('ok - a resumed walk gives each line its own words');
