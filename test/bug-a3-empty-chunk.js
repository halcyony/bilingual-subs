// A Chinese file with a long stretch of lines the English file has nothing
// near (theme song lyrics, credits) must not be called "another cut" when the
// rest is in sync. Run: node test/bug-a3-empty-chunk.js
import assert from 'node:assert/strict';

process.env.ALASS_PATH = '/nonexistent/alass'; // the built-in aligner
const { align } = await import('../src/align.js');

let seed = 7;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const english = [];
let t = 5000;
for (let i = 0; i < 250; i++) {
  const d = 1200 + Math.round(rnd() * 2500);
  english.push({ start: t, end: t + d, text: `line ${i}` });
  t += d + 300 + Math.round(rnd() * 4000);
}
// The same lines in Chinese, same timing, then 60 song lines a minute after
// the last English line.
const songFrom = english.at(-1).end + 60000;
const chinese = [
  ...english.map((c) => ({ ...c, text: '中文' })),
  ...Array.from({ length: 60 }, (_, i) => ({ start: songFrom + i * 4000, end: songFrom + i * 4000 + 3000, text: '歌词' })),
];

const r = await align(english, chinese, { useAlass: false });
assert.equal(r.medianShiftMs, 0, 'in sync');
assert.ok(r.timing.fixed, `a stretch with nothing to compare is not counted as off: chunk shifts ${r.timing.chunkShiftsMs.join(', ')}`);
assert.notEqual(r.timing.kind, 'drift', 'not another cut');
console.log('ok - a stretch of lines with no English near it says nothing about the timing');

// But with most of the file beside no English at all, it is probably another cut.
const most = [
  ...english.slice(0, 100).map((c) => ({ ...c, text: '中文' })),
  ...Array.from({ length: 200 }, (_, i) => ({ start: songFrom + i * 4000, end: songFrom + i * 4000 + 3000, text: '中文' })),
];
const m = await align(english, most, { useAlass: false });
assert.ok(!m.timing.fixed, 'mostly nothing to compare is not called right');
console.log('ok - a file that is mostly beside the English is still turned down');
