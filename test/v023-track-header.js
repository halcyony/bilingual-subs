// The picture size of an ASS track inside the video comes from its header
// (src/mkv.js), not from a guess. Run: node test/v023-track-header.js
import assert from 'node:assert/strict';
import { makeMkv, read } from './make-mkv.js';
import { readMkv } from '../src/mkv.js';
import { readText } from '../src/builtin.js';

const header = `[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080

[V4+ Styles]
Format: Name, Fontname, Fontsize, Alignment, MarginL, MarginR, MarginV
Style: Default,Arial,60,2,60,60,50
Style: Phone,Arial,40,7,60,60,50

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
const line = (n, style, text) => `${n},0,${style},,0,0,0,,${text}`;
const events = [
  ...[1, 2, 3, 4].map((n) => ({ track: 3, startMs: n * 3000, endMs: n * 3000 + 1500, data: line(n, 'Default', `Words ${n}.`) })),
  // Fits in 384x288 too, which is what a guess would say.
  { track: 3, startMs: 16_000, endMs: 18_000, data: line(5, 'Phone', '{\\pos(300,200)}Missed call') },
];

for (const zlib of [false, true]) {
  const made = makeMkv({ tracks: [{ n: 3, codec: 'S_TEXT/ASS', language: 'eng', header, zlib }], events });
  const info = await readMkv(read(made.buffer), made.buffer.length);
  const track = info.tracks[0];
  assert.deepEqual(track.ass.res, { x: 1920, y: 1080 });
  assert.deepEqual(JSON.parse(JSON.stringify(track.ass)), track.ass, 'can be saved');
  const got = await readText(read(made.buffer), track, { paceMs: 0 });
  assert.deepEqual(got.cues.map((c) => c.text), ['Words 1.', 'Words 2.', 'Words 3.', 'Words 4.']);
  assert.deepEqual(got.signs, [{ start: 16_000, end: 18_000, text: 'Missed call', an: 7, x: 300, y: 200 }]);
}

// A header that cannot be read changes nothing.
const odd = makeMkv({ tracks: [{ n: 3, codec: 'S_TEXT/ASS', language: 'eng', header: '\x78\x9c\x01\x02' }], events });
assert.equal((await readMkv(read(odd.buffer), odd.buffer.length)).tracks[0].ass, undefined);
console.log('track header: ok');
