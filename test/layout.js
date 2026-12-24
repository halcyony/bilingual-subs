// Checks for easier reading on a TV (src/layout.js). Run: node test/layout.js
import assert from 'node:assert/strict';
import { layout, readingMs } from '../src/layout.js';

// Stand-in Chinese text: characters by code point, not words.
const zh = (n, from = 0x5200) => String.fromCodePoint(...Array.from({ length: n }, (_, k) => from + k));
const en = (n) => 'a'.repeat(n);
const cue = (start, end, text = 'Hi.') => ({ start, end, text });
const run = (...cues) => layout(cues);
const ends = (...cues) => run(...cues).cues.map((c) => c.end);
const untouched = (...cues) => {
  const r = run(...cues);
  assert.deepEqual(r.cues, cues);
  assert.deepEqual(r.counts, { lengthened: 0, gapsClosed: 0, merged: 0 });
};

// 1. Reading time.
assert.equal(readingMs('Hi.'), 1000, 'at least a second');
assert.equal(readingMs(en(40)), 2000, '20 letters a second');
assert.equal(readingMs(zh(27)), 3000, '9 Chinese characters a second');
assert.equal(readingMs(`${zh(27)}\n${en(20)}`), 3000, 'the Chinese needs more');
assert.equal(readingMs(`${zh(9)}\n${en(80)}`), 4000, 'the English needs more');
assert.equal(readingMs(`- ${en(20)}\n- ${en(20)}`), 2000, 'two English lines add up');
assert.equal(readingMs(`${en(10)}, ${en(10)}!!! ...`), 1000, 'spaces and punctuation do not count');
assert.equal(readingMs(zh(100)), 6000, 'at most 6 s');

assert.deepEqual(ends(cue(5000, 5300)), [6000], 'the last cue is lengthened to a second');
assert.deepEqual(ends(cue(0, 1000, en(60))), [3000], 'longer text gets longer');
assert.deepEqual(ends(cue(0, 300), cue(5000, 7000)), [1000, 7000]);
assert.deepEqual(ends(cue(0, 300), cue(700, 2000, 'No.')), [700, 2000], 'never past the next start');
assert.deepEqual(ends(cue(0, 300), cue(300, 2000, 'No.')), [300, 2000], 'no free time');
untouched(cue(0, 9000, en(10))); // never shortened
untouched(cue(0, 7000, en(200))); // over 6 s and still too short to read
assert.equal(run(cue(0, 300)).counts.lengthened, 1);

// 2. Gaps.
assert.deepEqual(ends(cue(0, 2000), cue(2119, 4000, 'No.')), [2119, 4000]);
assert.equal(run(cue(0, 2000), cue(2119, 4000, 'No.')).counts.gapsClosed, 1);
untouched(cue(0, 2000), cue(2120, 4000, 'No.')); // 120 ms is not under 120 ms
assert.deepEqual(ends(cue(0, 300), cue(1050, 3000, 'No.')), [1050, 3000], 'the gap left by lengthening is closed');

// 3. Repeats.
{
  const r = run(cue(0, 2000), cue(2120, 4000), cue(4000, 6000));
  assert.deepEqual(r.cues, [cue(0, 6000)]);
  assert.equal(r.counts.merged, 2);
}
untouched(cue(0, 2000), cue(2121, 4000)); // too far apart
assert.equal(run(cue(0, 2000), cue(2000, 4000, 'Hi!')).cues.length, 2, 'not exactly the same text');
assert.deepEqual(run(cue(0, 200), cue(250, 500)).cues, [cue(0, 1000)], 'joined, then lengthened');

// 4. Two people in one cue keep their dashes.
for (const text of [`- ${zh(3)} - ${zh(3)}\n- a - b`, `－${zh(3)} －${zh(3)}\n- a - b`, `-${zh(3)} -${zh(3)}`, '- a - b']) {
  const r = run(cue(0, 100, text), cue(150, 300, text), cue(5000, 5100, text));
  assert.deepEqual(r.cues.map((c) => c.text), [text, text], text);
}

// 5. Left as they are.
untouched(cue(0, 500), cue(400, 600, 'No.')); // overlapping
untouched(cue(0, 500), cue(400, 900)); // overlapping repeats
untouched(cue(0, 500), cue(0, 500, 'No.')); // same start
// A short cue inside a long one, and the one after it that the long one still covers.
untouched(cue(0, 9000, 'a'), cue(1000, 1100, 'b'), cue(2000, 2100, 'c'));
for (const text of ['{\\an8}Hi.', '<i>Hi.</i>', `${zh(2)}\n{\\i1}Hi.`, 'one\ntwo\nthree']) {
  untouched(cue(0, 100, text), cue(150, 300, text));
  untouched(cue(0, 100, text));
}
// Their neighbours may still grow up to them or close the gap before them.
assert.deepEqual(ends(cue(0, 2000), cue(2050, 4000, '<i>x</i>')), [2050, 4000]);
assert.deepEqual(ends(cue(0, 100), cue(700, 900, '{\\an8}x')), [700, 900]);
// Text that only looks a little like a tag is ordinary text.
assert.deepEqual(ends(cue(0, 100, 'a < b > c')), [1000]);

// 6. Starts, input and order.
{
  const input = [cue(8000, 8100, 'c'), cue(0, 100, 'a'), cue(3000, 3100, 'b')];
  const copy = structuredClone(input);
  const r = layout(input);
  assert.deepEqual(input, copy, 'the input is not modified');
  assert.deepEqual(r.cues, [cue(8000, 9000, 'c'), cue(0, 1000, 'a'), cue(3000, 4000, 'b')]);
  assert.deepEqual(layout([]), { cues: [], counts: { lengthened: 0, gapsClosed: 0, merged: 0 } });
  assert.equal(layout([{ ...cue(0, 100), style: 'x' }]).cues[0].style, 'x', 'other fields stay');
  assert.deepEqual(layout([cue(0, 100)], { minMs: 2000 }).cues, [cue(0, 2000)], 'options');
}
{
  const many = Array.from({ length: 2000 }, (_, i) => cue(i * 1500, i * 1500 + 700, `${zh(10)}\n${en(30 + (i % 3))}`));
  layout(many); // warm up
  const t = performance.now();
  layout(many);
  const took = performance.now() - t;
  assert.ok(took < 50, `2,000 cues in ${took.toFixed(1)} ms`);
}

console.log('layout: all checks passed');
