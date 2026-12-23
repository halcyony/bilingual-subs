// Checks for filling English lines without Chinese (src/fill.js). Run: node test/fill.js
import assert from 'node:assert/strict';
import { alike, comparePairs, fillGaps } from '../src/fill.js';

assert.equal(alike('我们走吧。', '我們走吧'), 1, 'script and punctuation do not count');
assert.equal(alike('你好', '再见'), 0);

// 60 lines, one every 5 s, each with its own characters.
const zh = (i) => String.fromCodePoint(...Array.from({ length: 6 }, (_, k) => 0x5200 + i * 6 + k));
const cue = (i, text, shift = 0) => ({ start: i * 5000 + shift, end: i * 5000 + 2000 + shift, text });
const all = Array.from({ length: 60 }, (_, i) => i);
const gaps = [10, 30, 31];
const main = all.filter((i) => !gaps.includes(i)).map((i) => cue(i, zh(i)));
const out = all.map((i) => cue(i, gaps.includes(i) ? `Line number ${i}` : `${zh(i)}\nLine number ${i}`));
const other = all.map((i) => cue(i, zh(i), 100));
const textAt = (r, i) => r.cues[i].text;

let r = fillGaps(out, main, other);
assert.equal(r.filled, 3);
for (const i of gaps) assert.equal(textAt(r, i), `${zh(i)}\nLine number ${i}`);
assert.deepEqual(r.cues.filter((_, i) => !gaps.includes(i)), out.filter((_, i) => !gaps.includes(i)), 'lines that have Chinese stay as they are');
assert.equal(textAt({ cues: out }, 10), 'Line number 10', 'the input is not changed');

assert.deepEqual(r.added.map((z) => z.text), gaps.map(zh), 'what was taken');

// Another title with the same timing adds nothing.
r = fillGaps(out, main, all.map((i) => cue(i, zh(i + 100))));
assert.equal(r.filled, 0);
// Neither does a file that agrees elsewhere but not around the gap.
r = fillGaps(out, main, all.map((i) => cue(i, i > 25 ? zh(i + 100) : zh(i))));
assert.equal(textAt(r, 10), `${zh(10)}\nLine number 10`);
assert.equal(textAt(r, 30), 'Line number 30');
// A line the main file has a few seconds away is not repeated.
r = fillGaps(out, main, all.map((i) => cue(i, i === 10 ? zh(11) : zh(i))));
assert.equal(textAt(r, 10), 'Line number 10');
assert.equal(r.filled, 2);
// Sound descriptions stay as they are.
r = fillGaps(out.map((c, i) => (i === 10 ? { ...c, text: '[door slams]' } : c)), main, other);
assert.equal(textAt(r, 10), '[door slams]');
// Text nobody says is not taken: credits, signs, anything under a music mark.
const only10 = (en10, zh10) => fillGaps(out.map((c, i) => (i === 10 ? { ...c, text: en10 } : c)), main, other.map((c, i) => (i === 10 ? { ...c, text: zh10 } : c)));
for (const [en10, zh10] of [['♪', '往前走'], ['Duoduo!', '北京第三地下城入口'], ['Thanks for watching this', '某某字幕组']]) assert.equal(textAt(only10(en10, zh10), 10), en10);
for (const [en10, zh10] of [['Run?', '跑？'], ['Go now!', '老爷，快走']]) assert.equal(textAt(only10(en10, zh10), 10), `${zh10}\n${en10}`);
// Too few lines to compare: not used.
assert.equal(fillGaps(out.slice(0, 15), main.slice(0, 14), other.slice(0, 15)).filled, 0);
assert.ok(comparePairs(main, other).every((p) => p.alike === 1));
console.log('fill: all assertions passed');
