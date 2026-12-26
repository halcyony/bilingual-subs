// Signs in a long stretch without dialogue follow a change of speed
// (src/signs.js). Run: node test/v023-sign-speed.js
import assert from 'node:assert/strict';
import { retime } from '../src/signs.js';

const cues = (...starts) => starts.map((start) => ({ start, end: start + 2000, text: 'x' }));
const speed = 25 / 23.976;
const from = cues(10_000, 110_000);
const to = from.map((c) => ({ ...c, start: Math.round(c.start * speed), end: Math.round(c.end * speed) }));
const [sign] = retime([{ start: 60_000, end: 100_000, text: 'a' }], from, to);
assert.ok(Math.abs(sign.start - 60_000 * speed) < 5, `start ${sign.start}`);
assert.ok(Math.abs(sign.end - 100_000 * speed) < 5, `end ${sign.end}`);
// A cut (3 s taken out between the second and third line) is still a cut.
const before = cues(10_000, 20_000, 110_000, 120_000);
const after = before.map((c, i) => ({ ...c, start: c.start - (i > 1 ? 3000 : 0), end: c.end - (i > 1 ? 3000 : 0) }));
assert.deepEqual(retime([{ start: 30_000, end: 32_000 }, { start: 100_000, end: 102_000 }], before, after).map((s) => s.start), [30_000, 97_000]);
console.log('sign speed: ok');
