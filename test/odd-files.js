// Odd subtitle files and overlapping lines. All text is made up.
// Run: node test/odd-files.js
import assert from 'node:assert/strict';
import { decode } from '../src/encoding.js';
import { mergeBilingual } from '../src/merge.js';
import { parse } from '../src/subtitle.js';

const cue = (start, end, text) => ({ start, end, text });
const at = (s) => `00:00:${String(s).padStart(2, '0')},000`;
const time = (a, b) => `${at(a)} --> ${at(b)}`;
const lines = (...l) => l.join('\n');
const texts = (cues) => cues.map((c) => c.text);

// Short lines spoken during a long caption get their own Chinese.
{
  const en = [cue(0, 9000, 'A long caption'), cue(1000, 3000, 'First line'), cue(4000, 6000, 'Second line')];
  const zh = [cue(1000, 3000, '第一句'), cue(4000, 6000, '第二句')];
  assert.deepEqual(texts(mergeBilingual(zh, en)), ['A long caption', '第一句\nFirst line', '第二句\nSecond line']);
  // Chinese for the caption itself still goes to the caption.
  assert.ok(mergeBilingual([cue(0, 9000, '说明')], en)[0].text.startsWith('说明\nA long caption'));
}

// SRT: text after a blank line stays with its cue.
{
  const srt = lines('1', time(1, 2), '你好', '', 'Hello', '', 'Again', '', '2', time(3, 4), 'Bye', '');
  assert.deepEqual(parse(srt), [cue(1000, 2000, '你好\nHello\nAgain'), cue(3000, 4000, 'Bye')]);
  // A blank line right after the timing line.
  assert.deepEqual(parse(lines('1', time(1, 2), '', 'Late', '')), [cue(1000, 2000, 'Late')]);
  // At the end of the file.
  assert.deepEqual(parse(lines('1', time(1, 2), 'One', '', 'Two', '')), [cue(1000, 2000, 'One\nTwo')]);
  // The next cue's number is not text, wherever the blank lines are.
  assert.deepEqual(texts(parse(lines('1', time(1, 2), 'One', '', '2', '', time(3, 4), 'Two', '', '3', ''))), ['One', 'Two']);
  assert.deepEqual(texts(parse(lines('1', time(1, 2), 'One', '', 'more', '2', time(3, 4), 'Two'))), ['One\nmore', 'Two']);
  // A number that is what is said stays.
  assert.deepEqual(texts(parse(lines('1', time(1, 2), '1984', '', '2', time(3, 4), 'Two'))), ['1984', 'Two']);
  assert.deepEqual(texts(parse(lines('1', time(1, 2), 'Call', '', '911', '', '2', time(3, 4), 'Two'))), ['Call\n911', 'Two']);
  assert.deepEqual(texts(parse(lines(time(1, 2), '1984', '', time(3, 4), 'Two'))), ['1984', 'Two']);
  // Text under a damaged timing line is not moved into the cue before it.
  assert.deepEqual(texts(parse(lines('1', time(1, 2), 'One', '', '2', '00:00:0x,000 --> ?', 'Lost', '', 'Also lost', '', '3', time(3, 4), 'Three'))), ['One', 'Three']);
}

// WebVTT: NOTE, STYLE and REGION blocks and cue names are not text.
{
  const vtt = lines(
    'WEBVTT', 'Kind: captions', '',
    'intro', time(1, 2), 'One', '',
    'NOTE a remark', 'over two lines', '',
    'STYLE', '::cue { color: red }', '',
    'REGION', 'id:top', '',
    'second', time(3, 4), 'Two', '',
    'NOTE', 'at the end', '',
  );
  assert.deepEqual(texts(parse(vtt, 'a.vtt')), ['One', 'Two']);
}

// Line ends with a doubled carriage return.
{
  const srt = lines('1', time(1, 2), 'One', '', '2', time(3, 4), 'Two', '');
  for (const eol of ['\r\r\n', '\r\n', '\r']) {
    const { text } = decode(Buffer.from(srt.replaceAll('\n', eol)));
    assert.equal(text, srt, JSON.stringify(eol));
    assert.equal(parse(text).length, 2);
  }
}

// ASS.
{
  const ass = (...events) => lines(
    '[Script Info]', '', '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events.map(([s, text, effect = '', style = 'Default']) => `Dialogue: 0,0:00:0${s}.00,0:00:0${s + 1}.00,${style},,0,0,0,${effect},${text}`),
  );
  // Outline and fill layers say the same thing once; other text is still added.
  assert.deepEqual(texts(parse(ass([1, '{\\bord3}你好', '', 'Outline'], [1, '{\\bord0}你好', '', 'Fill'], [1, 'Hello'], [1, 'Hello']))), ['你好\nHello']);
  assert.deepEqual(texts(parse(ass([1, '你好\\NHello'], [1, '你好\\NHello']))), ['你好\nHello']);
  // A shorter line is not "already there" because it is part of a longer one.
  assert.deepEqual(texts(parse(ass([1, 'Nothing'], [1, 'No']))), ['Nothing\nNo']);
  // Everything in braces is hidden.
  assert.deepEqual(texts(parse(ass([1, '{*\\pos(1,2)}你好{译注: 说明}'], [3, '{note only}']))), ['你好']);
  // Karaoke effect lines and drawings are left out.
  assert.deepEqual(texts(parse(ass([1, 'a', 'fx'], [1, 'b', 'FX'], [2, '{\\p1}m 0 0 l 1 1'], [3, 'Kept', 'Banner;5']))), ['Kept']);
}

console.log('odd-files: all assertions passed');
