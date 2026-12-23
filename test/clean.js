// Checks for removing adverts and credits and repairing text (src/clean.js).
// Run: node test/clean.js
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.OPENSUBTITLES_API_KEY = 'test';
for (const k of ['SUBDL_API_KEY', 'ASSRT_TOKEN', 'WYZIE_API_KEY', 'SUBSOURCE_API_KEY', 'ZHSUB_URL', 'DEEPL_API_KEY', 'ANTHROPIC_API_KEY', 'CACHE_DIR', 'CLEAN_LINES']) process.env[k] = '';
process.env.RESULTS_DIR = mkdtempSync(path.join(tmpdir(), 'bisubs-clean-'));
process.env.LOGS_DIR = mkdtempSync(path.join(tmpdir(), 'bisubs-clean-'));

const { cleanCues, repairLine } = await import('../src/clean.js');
const { toSrt } = await import('../src/subtitle.js');

// Stand-in Chinese text: characters by code point, not words.
const zh = (i, n = 6) => String.fromCodePoint(...Array.from({ length: n }, (_, k) => 0x5200 + i * 8 + k));
// The credit seen on a real film.
const REAL = '视频压制:操蛋人生 字幕:操蛋人生 QQ:82883464';

// One cue in the middle of a file (away from the edges), cleaned.
const filler = (i) => ({ start: i * 5000, end: i * 5000 + 2000, text: `${zh(i)}\nLine number ${i}` });
const clean = (text, at = 20) => {
  const cues = Array.from({ length: 40 }, (_, i) => filler(i));
  cues[at] = { ...cues[at], text };
  const r = cleanCues(cues);
  return r.cues.find((c) => c.start === at * 5000)?.text ?? null;
};
const kept = (text, at) => assert.equal(clean(text, at), text, `kept: ${text}`);
const gone = (text, at) => assert.equal(clean(text, at), null, `removed: ${text}`);
const becomes = (text, want, at) => assert.equal(clean(text, at), want, `trimmed: ${text}`);

// Credits and adverts.
gone(REAL);
becomes(`${REAL}\nWhere are you going?`, 'Where are you going?');
becomes(`${zh(1)} ${REAL}\nWhere are you going?`, `${zh(1)}\nWhere are you going?`);
gone('www.example.com');
gone('QQ:82883464');
gone('QQ 82883464');
becomes(`${zh(1)}www.example.com\nHello there.`, 'Hello there.');
becomes(`${zh(1)} bbs.example.net\nHello there.`, `${zh(1)}\nHello there.`);
becomes('时间轴：张三\nHello there.', 'Hello there.');
becomes('校對: 张三 压制: 李四\nHello there.', 'Hello there.');
becomes('翻译：John Smith\nHello there.', 'Hello there.');
becomes('字幕:张三\nHello there.', 'Hello there.', 1);
becomes('字幕:张三\nHello there.', 'Hello there.', 38);
becomes('本字幕仅供学习\nHello there.', 'Hello there.');
gone('Subtitles by SomeName');
gone('Synced and corrected by Someone_1');
gone('Support us, become a VIP member at www.OpenSubtitles.org');
becomes(`${zh(1)}\nSubtitles by SomeName`, zh(1));

// Dialogue stays.
kept(`${zh(1)}字幕${zh(2)}\nDid you read the subtitles?`);
kept(`${zh(1)}翻译${zh(2)}\nI need a translator.`, 1);
kept(`字幕${zh(1)}\nThe words on the screen.`, 1);
kept(`翻译：${zh(1)}\nHe says we should leave.`); // one label, mid-file
kept(`翻译：${zh(1)}。\nHe says we should leave.`, 1); // a sentence, not a name
kept('翻译：张三\nTranslation: Zhang San.', 1);
kept(`${zh(1)}：${zh(2)}\nListen.`, 1);
kept(`${zh(1)}google.com${zh(2)}\nJust look on google.com.`);
kept(`${zh(1)}google.com\ngoogle.com`);
kept(`${zh(1)} QQ:82883464\nMy number is 82883464.`);
kept(`${zh(1)}QQ${zh(2)}\nAdd me.`);
kept(`${zh(1)}\nGo to www.example.com and see.`);
kept(`${zh(1)}\nThe subtitles by the door were wrong.`);
kept(`${zh(1)}\nSync by midnight or else.`);
kept(`- ${zh(1)} - ${zh(2)}\n- Yes. - No.`);

// Notices and credits without a colon or address, at the start or end only. The
// marker words are those seen on cached real files; names are stand-ins.
const noticeLine = `本字幕仅供学习交流，严禁用于商业用途`;
for (const at of [1, 38]) {
  gone(`${zh(1)}影视论坛荣誉出品\n${noticeLine}`, at);
  gone(`本作品由Some Team傾情奉獻\n感謝原作提供資源.僅供內部學習交流.嚴禁用於商業行為!\n請自覺於下載後24小時內刪除!${zh(2)}`, at);
  gone(`更多精彩 盡在www.SomeTeam.com`, at);
  gone(`字幕由本人（${zh(1)}）OCR自WEB版本  转载或压制必须注明[${zh(1)}]`, at);
  gone('Compression:Some-Name Subtitles:Some-Name', at);
  gone('Downloaded From www.AllSubs.org', at);
  becomes(`字幕由本人（${zh(1)}）OCR自WEB版本  转载或压制必须注明[${zh(1)}]\nHello there.`, 'Hello there.', at);
}
// The same lines in the middle of a file stay.
for (const text of [`本作品由${zh(1)}傾情奉獻`, 'Compression:Some-Name Subtitles:Some-Name', `請自覺於下載後24小時內刪除`]) kept(text);
kept(`字幕由本人OCR自WEB版本 转载或压制必须注明`);
assert.equal(clean(`${zh(1)}影视论坛荣誉出品\n${noticeLine}`), `${zh(1)}影视论坛荣誉出品`, 'mid-file: only the notice goes, as before');
// Dialogue near the start or end that uses one of those words stays.
for (const text of [
  `${zh(1)}论坛${zh(2)}出品\nThe forum made it.`, // no notice in the cue
  `请在24小时内删除${zh(1)}\nDelete it within 24 hours.`,
  `转载${zh(1)}\nYou may repost it.`,
  `请注明${zh(1)}，不要转载\nName the source.`, // not about subtitles
  `${zh(1)}仅供${zh(2)}\nFor reference only.`,
  `更多精彩${zh(1)}\nMore to come.`,
  'Compression: good. Timing: perfect.',
  'Subtitles: Off Timing: Bad', // no job done on a video file
  'Compression: it hurts. Encoding: none of it.',
  'I downloaded from www.example.com yesterday.',
  'Downloaded from the ship computer.',
]) kept(text, 1);

// Repairs.
assert.equal(repairLine(`${zh(1)},${zh(2)}?${zh(3)}! ${zh(4)}.${zh(5)}`), `${zh(1)}，${zh(2)}？${zh(3)}！${zh(4)}。${zh(5)}`);
assert.equal(repairLine(`<i>${zh(1)}</i>  <font color="#fff">${zh(2)}</font>{\\an8}`), `${zh(1)} ${zh(2)}`);
assert.equal(repairLine('Tom &amp; Jerry,  at 10:30... <3'), 'Tom & Jerry, at 10:30... <3');
assert.equal(repairLine(`${zh(1)}...${zh(2)} 3.5, ok`), `${zh(1)}...${zh(2)} 3.5, ok`);

// Timing and order of what is left do not change; the input is not changed.
const input = [filler(0), { start: 7000, end: 8000, text: REAL }, filler(2)];
const r = cleanCues(input);
assert.deepEqual(r.cues, [input[0], input[2]]);
assert.equal(r.removed, 1);
assert.equal(input[1].text, REAL);

// The pipeline cleans what it serves, and CLEAN_LINES (config.cleanLines) turns
// it off. A stub stands in for Cinemeta and OpenSubtitles.
const english = Array.from({ length: 60 }, (_, i) => ({ start: 5000 + i * 4000, end: 6500 + i * 4000 + (i % 7) * 200, text: `This is spoken line number ${i} here.` }));
const chinese = english.map((c, i) => ({ ...c, text: i === 30 ? `${REAL}\n${zh(1)}` : `这是我们的${zh(i)}` }));
chinese.push({ start: 300000, end: 303000, text: REAL });
const json = (o) => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  if (u.host === 'v3-cinemeta.strem.io') return json({ meta: { name: 'Some Film', releaseInfo: '1999', country: 'United States' } });
  if (u.pathname.endsWith('/subtitles')) {
    const isEn = u.searchParams.get('languages') === 'en';
    return json({ data: [{ attributes: { subtitle_id: isEn ? '1' : '2', language: isEn ? 'en' : 'zh-cn', download_count: 10, release: 'Some.Film.1999.1080p.BluRay', files: [{ file_id: isEn ? 11 : 22, file_name: 'f.srt' }] } }] });
  }
  if (u.pathname.endsWith('/download')) return json({ link: `https://dl.example/${JSON.parse(opts.body).file_id}` });
  if (u.host === 'dl.example') return new Response(toSrt(u.pathname === '/11' ? english : chinese));
  throw new Error(`unexpected fetch ${url}`);
};
const { run } = await import('../src/pipeline.js');
const { config } = await import('../src/config.js');
assert.equal(config.cleanLines, true, 'on by default');
const go = () => run({ imdbId: 'tt0000001', log: () => {} });
let res = await go();
assert.equal(res.mode, 'merged');
assert.ok(res.srt.includes('spoken line number 30'), 'the English line stays');
assert.ok(!res.srt.includes('82883464'), 'no credit in the output');
config.cleanLines = false;
res = await go();
assert.ok(res.srt.includes('82883464'), 'turned off: left as it was');

console.log('clean: all checks passed');
