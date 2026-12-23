// Checks for the large-Chinese ASS copy (src/ass.js). Run: node test/ass.js
import assert from 'node:assert/strict';
import { toAss } from '../src/ass.js';

const srt = (cues) => cues.map(([time, text], i) => `${i + 1}\n${time}\n${text}\n`).join('\n');
const events = (ass) => ass.split('\n').filter((l) => l.startsWith('Dialogue:'));

const ass = toAss(srt([
  ['00:00:01,000 --> 00:00:02,500', '你好，世界\nHello, world'],
  ['00:01:00,004 --> 00:01:00,006', '只有中文'],
  ['00:02:00,000 --> 00:02:01,000', 'English only'],
  ['00:03:00,000 --> 00:03:01,000', '<i>{大}括号\\N</i>\n<font color="red">a {b} c:\\d</font>'],
  ['99:00:00,000 --> 99:59:59,000', '很晚'],
]));
assert.match(ass, /^\[Script Info\]\n/);
for (const line of ['PlayResX: 1920', 'PlayResY: 1080', 'WrapStyle: 0']) assert.ok(ass.includes(`\n${line}\n`), line);
assert.equal(ass.match(/^Style: /gm).length, 1);
assert.match(ass, /^Style: Default,Arial,48,&H00FFFFFF,&H000000FF,&H00000000,.*,2,60,60,50,1$/m);
assert.deepEqual(events(ass).map((l) => l.replace('Default,,0,0,0,,', '')), [
  'Dialogue: 0,0:00:01.00,0:00:02.50,{\\fnMicrosoft YaHei\\b0}{\\fs77}你好，世界\\N{\\fnArial\\b0}{\\fs48}Hello, world',
  'Dialogue: 0,0:01:00.00,0:01:00.01,{\\fnMicrosoft YaHei\\b0}{\\fs77}只有中文',
  'Dialogue: 0,0:02:00.00,0:02:01.00,{\\fnArial\\b0}{\\fs48}English only',
  'Dialogue: 0,0:03:00.00,0:03:01.00,{\\fnMicrosoft YaHei\\b0}{\\fs77}大括号\\N{\\fnArial\\b0}{\\fs48}a b c:d',
  'Dialogue: 0,9:59:59.98,9:59:59.99,{\\fnMicrosoft YaHei\\b0}{\\fs77}很晚',
]);
// A long Chinese line is broken, without losing text or starting a line with
// punctuation; a short one is left alone.
const long = `${'长'.repeat(22)}，${'句'.repeat(20)} OpenSubtitles 完`;
const parts = events(toAss(srt([['00:00:01,000 --> 00:00:02,000', long]])))[0].split(',,0,0,0,,')[1].split('\\N').map((l) => l.replace('{\\fnMicrosoft YaHei\\b0}{\\fs77}', ''));
assert.deepEqual(parts, [`${'长'.repeat(22)}，`, `${'句'.repeat(20)}`, 'OpenSubtitles 完']);
console.log('ass: all assertions passed');
