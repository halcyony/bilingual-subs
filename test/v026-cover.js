// v0.26: two-language files that cover only part of a title, seasons named by a
// folder, files that count from 1:00:00, mixed writing and encodings. Mock
// data, no network. Run: node test/v026-cover.js (the CD runs need alass).
import assert from 'node:assert/strict';
import iconv from 'iconv-lite';

process.env.OPENSUBTITLES_API_KEY = 'test';
for (const k of ['SUBDL_API_KEY', 'ASSRT_TOKEN', 'WYZIE_API_KEY', 'SUBSOURCE_API_KEY', 'ZHSUB_URL', 'DEEPL_API_KEY', 'ANTHROPIC_API_KEY', 'CACHE_DIR', 'OPENSUBTITLES_USERNAME', 'OPENSUBTITLES_PASSWORD']) process.env[k] = '';
process.env.MAX_OPENSUBTITLES_DOWNLOADS = '6';

const { toSrt, parse } = await import('../src/subtitle.js');
const { findAlass } = await import('../src/align.js');
const { run, fromZero, farFromReference } = await import('../src/pipeline.js');
const { coversTooLittle, hasTooFewLines } = await import('../src/cover.js');
const { episodeOf, nameMatchesEpisode } = await import('../src/episode.js');
const { tidyScript, splitLangs } = await import('../src/detect.js');
const { decode } = await import('../src/encoding.js');

const random = (seed) => () => (seed = (seed * 48271) % 2147483647) / 2147483647;
// Characters of the sentences in test/pipeline.mock.js.
const POOL = [...new Set('你好我们走吧这个地方真的很安静他说他会回来的希望是一件好事我们在监狱里过了很多年')];
const sentence = (seed) => {
  const r = random(seed);
  return Array.from({ length: 8 }, () => POOL[Math.floor(r() * POOL.length)]).join('');
};
const N = 400;
let t = 5000;
const gap = random(7);
const english = Array.from({ length: N }, (_, i) => {
  const start = t;
  const end = start + 1200 + Math.floor(gap() * 2000);
  t = end + 300 + Math.floor(gap() * 4000);
  return { start, end, text: `This is what they said, line ${i}.` };
});
const zh = english.map((c, i) => ({ ...c, text: sentence(1000 + i) }));
const two = english.map((c, i) => ({ ...c, text: `${zh[i].text}\n${c.text}` }));
const later = (cues, ms) => cues.map((c) => ({ ...c, start: c.start + ms, end: c.end + ms }));
const HAN = /\p{Script=Han}/u;

// ---- what counts as too little
assert.equal(coversTooLittle(two, english), false);
assert.equal(coversTooLittle(two.slice(0, 25), english), true);
assert.equal(coversTooLittle(two.filter((_, i) => i % 6), english), false, 'short lines left out here and there');
assert.equal(coversTooLittle(two.map((c, i) => (i < 360 ? c : zh[i])), english), true, 'the last tenth has no English');
assert.equal(coversTooLittle(two.filter((_, i) => i % 3), english), true, 'a third is missing throughout');
// Sounds and songs in the English file are no missing lines.
const sounds = later(english, 500).map((c, i) => ({ ...c, start: english[i].end + 50, end: english[i].end + 250, text: i % 2 ? '[door slams]' : '♪ la la la ♪' }));
assert.equal(coversTooLittle(two, [...english, ...sounds].sort((a, b) => a.start - b.start)), false);
// The video's own times have no text.
assert.equal(coversTooLittle(two.slice(0, 200), english.map(({ start, end }) => ({ start, end }))), true);
assert.equal(hasTooFewLines(two.slice(0, 200), N), true);
assert.equal(hasTooFewLines(two, N), false);
assert.equal(hasTooFewLines(two, 0), false);

// ---- whole runs
let served = {};
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  const json = (o) => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json' } });
  if (u.host === 'v3-cinemeta.strem.io') return json({ meta: { name: 'Film', releaseInfo: '1994', country: 'United States' } });
  if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/subtitles')) {
    const isEn = u.searchParams.get('languages') === 'en';
    const data = Object.keys(served).filter((n) => n.startsWith('en') === isEn).map((n) => ({ attributes: { subtitle_id: n, language: isEn ? 'en' : 'zh-cn', download_count: 10, release: 'Film', files: [{ file_id: n, file_name: `Film.${n}.srt` }] } }));
    return json({ data });
  }
  if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/download')) return json({ link: `https://dl.example/${JSON.parse(opts.body).file_id}` });
  if (u.host === 'dl.example') return new Response(toSrt(served[u.pathname.slice(1)]));
  throw new Error(`unexpected request: ${u.host}`);
};
const whole = async (files) => {
  served = files;
  const lines = [];
  const result = await run({ imdbId: 'tt0000001', translate: false, log: (l) => lines.push(l) });
  const cues = parse(result.srt, 'x.srt');
  return {
    result,
    cues,
    lines: lines.join('\n'),
    zh: cues.filter((c) => HAN.test(c.text)).length,
    en: cues.filter((c) => /[a-z]{2}/.test(c.text)).length,
  };
};
const full = (w, what) => assert.ok(w.zh >= N * 0.98 && w.en >= N * 0.98, `${what}: ${w.zh} Chinese and ${w.en} English of ${N}\n${w.lines}`);

// A whole two-language file is still the first choice, as it is.
let w = await whole({ en: english, zh, two });
full(w, 'whole');
assert.equal(w.result.mode, 'bilingual');
assert.equal(w.result.chosen.id, 'opensubtitles:two');

full(await whole({ en: english, zh, two: two.slice(0, 25) }), 'the first 25 lines');
full(await whole({ en: english, zh, two: two.slice(0, 200) }), 'the first half');
for (const share of [0.5, 0.7, 0.9]) {
  full(await whole({ en: english, zh, two: two.map((c, i) => (i < N * share ? c : zh[i])) }), `English on the first ${share * 100}%`);
  full(await whole({ en: english, zh, two: two.map((c, i) => (i < N * share ? c : english[i])) }), `Chinese on the first ${share * 100}%`);
}
// Nothing else has the missing Chinese: its English comes from the English file.
w = await whole({ en: english, two: two.slice(0, 200) });
assert.equal(w.zh, 200);
assert.equal(w.en, N);
// No English file: a whole Chinese file goes before a scrap with both languages.
w = await whole({ zh, two: two.slice(0, 25) });
assert.equal(w.zh, N, w.lines);
// A whole file with two languages, no English file, one Chinese file: as before.
w = await whole({ zh, two });
assert.equal(w.result.mode, 'bilingual');

// ---- counting from 1:00:00
const HOUR = 3600000;
assert.equal(fromZero(later(two, HOUR))[0].start, two[0].start);
assert.equal(fromZero(later(two, 10 * HOUR))[0].start, two[0].start);
assert.equal(fromZero(later(two, 50 * 60000))[0].start, two[0].start + 50 * 60000, 'not in a later hour');
assert.equal(fromZero(later(two, HOUR + 20 * 60000))[0].start, two[0].start + HOUR + 20 * 60000, 'late in the hour: believed');
assert.equal(fromZero(later(two, HOUR).slice(0, 50))[0].start, two[0].start + HOUR, 'too few lines to judge');
for (const about of [{ name: 'Film.CD2.srt' }, { flags: { multiPart: true } }, { flags: { foreignPartsOnly: true } }]) {
  assert.equal(fromZero(later(two, HOUR), about)[0].start, two[0].start + HOUR);
}
const signed = later(two, HOUR);
signed.signs = later([{ start: 9000, end: 10000, text: '出口' }], HOUR);
assert.equal(fromZero(signed).signs[0].start, 9000);
w = await whole({ two: later(two, HOUR) });
assert.ok(Math.abs(w.cues[0].start - two[0].start) < 100, 'two languages, nothing else');
w = await whole({ en: later(english, HOUR), zh });
assert.ok(Math.abs(w.cues[0].start - two[0].start) < 100, 'an English file an hour late does not pull the Chinese along');

// A file left far from the English timing: that timing is offered, unless the
// speed differs too.
const left = (timing) => ({ alignment: { timing: { kind: 'offset', fixed: true, fpsRatio: 1, ...timing } } });
assert.deepEqual(farFromReference(40020, left()), { shiftMs: -40000, support: 1 });
assert.equal(farFromReference(10000, left()), null);
assert.equal(farFromReference(40000, left({ fpsRatio: 25 / 23.976 })), null);
assert.equal(farFromReference(40000, left({ kind: 'drift' })), null);

// ---- two halves
if (findAlass()) {
  const offset = two[200].start - 2000;
  full(await whole({ en: english, CD1: two.slice(0, 200), CD2: later(two.slice(200), -offset), zh }), 'CD1, CD2 and a whole Chinese file');
  w = await whole({ en: english, CD1: two.slice(0, 200), CD2: later(two.slice(200), -offset) });
  assert.ok(w.zh >= N * 0.95 && w.en >= N * 0.98, `CD1 and CD2 alone: ${w.zh}, ${w.en}\n${w.lines}`);
} else {
  console.log('v026-cover: alass not found, CD runs skipped');
}

// ---- seasons
for (const [name, season] of [['Show/Season 2/03.srt', 2], ['S02/03.srt', 2], ['Show/Season.1/Show - 03.ass', 1], ['第二季/03.srt', 2], ['第二季/第03集.srt', 2], ['Season 2\\03.srt', 2], ['Season 1/Extras/03.srt', 1]]) {
  assert.deepEqual(episodeOf(name), { season, episodes: [3, 3] }, name);
}
assert.equal(episodeOf('Season 1/Show.S02E03.srt').season, 2, 'the name itself goes first');
for (const name of ['Specials/03.srt', 'Films 2/03.srt', 'pack/03.srt']) assert.equal(episodeOf(name).season, null, name);
assert.equal(nameMatchesEpisode('Season 1/03.srt', 2, 3), false);
assert.equal(nameMatchesEpisode('Season 2/03.srt', 2, 3), true);

// ---- mixed writing
assert.equal(tidyScript('這個地方真的很安靜\n你好', 'simplified'), '这个地方真的很安静\n你好');
assert.equal(tidyScript('他說', 'simplified'), '他说');
for (const line of ['乾隆是著名的皇帝', '他会回来的', '瞭望', 'Hello there']) assert.equal(tidyScript(line, 'simplified'), line);
w = await whole({ en: english, zh: zh.map((c, i) => (i % 10 ? c : { ...c, text: '這個地方真的很安靜' })) });
assert.ok(!/[這個靜]/.test(w.result.srt), 'a tenth of the lines in Traditional');
assert.deepEqual(splitLangs('找Tom。\nFind Tom.'), { zh: '找Tom。', en: 'Find Tom.' });

// ---- an encoding that changes half way
const lines = zh.map((c) => c.text);
const want = lines.join('\n');
for (const part of [0.05, 0.5, 0.95]) {
  const n = Math.round(N * part);
  const mix = (a, b) => Buffer.concat([a(lines.slice(0, n).join('\n')), Buffer.from('\n'), b(lines.slice(n).join('\n'))]);
  const gbk = (s) => iconv.encode(s, 'gb18030');
  const utf8 = (s) => Buffer.from(s);
  assert.equal(decode(mix(gbk, utf8)).text, want, `${part} GBK, then UTF-8`);
  assert.equal(decode(mix(utf8, gbk)).text, want, `${part} UTF-8, then GBK`);
  assert.equal(decode(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), mix(utf8, gbk)])).text, want, 'with a byte order mark');
}
assert.equal(decode(iconv.encode(want, 'gb18030')).encoding, 'gbk');
const damaged = Buffer.from(want);
for (let i = 100; i < damaged.length; i += 2000) damaged[i] = 0xff;
assert.equal(decode(damaged).encoding, 'utf-8', 'a few damaged bytes are no second encoding');
console.log('v026-cover: all assertions passed');
