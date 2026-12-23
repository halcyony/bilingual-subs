// Checks for combining half-complete Chinese files (src/parts.js). Mock data,
// no network. Run: node test/parts.js (the CD1/CD2 run needs alass).
import assert from 'node:assert/strict';

process.env.OPENSUBTITLES_API_KEY = 'test';
for (const k of ['SUBDL_API_KEY', 'ASSRT_TOKEN', 'WYZIE_API_KEY', 'SUBSOURCE_API_KEY', 'ZHSUB_URL', 'DEEPL_API_KEY', 'ANTHROPIC_API_KEY', 'CACHE_DIR']) process.env[k] = '';
process.env.MAX_OPENSUBTITLES_DOWNLOADS = '6';

const { addParts, findHoles, onsetFit, partMarker } = await import('../src/parts.js');
const { toSrt } = await import('../src/subtitle.js');
const { findAlass } = await import('../src/align.js');
const { run } = await import('../src/pipeline.js');

// A fixed pseudo-random sequence, so every run sees the same files.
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
  return { start, end, text: `This is line number ${i} of the film.` };
});
const zh = english.map((c, i) => ({ start: c.start, end: c.end, text: sentence(1000 + i) }));
const elsewhere = zh.map((c, i) => ({ ...c, text: sentence(900000 + i * 17) }));
const merged = (main) => english.map((c) => {
  const z = main.find((m) => m.start === c.start);
  return z ? { ...c, text: `${z.text}\n${c.text}` } : c;
});
const HAN = /\p{Script=Han}/u;
const withChinese = (cues) => cues.filter((c) => HAN.test(c.text)).length;

// The helpers.
assert.deepEqual(partMarker('Some.Film.CD2.chs.srt'), { part: 2, rest: 'somefilmchs' });
assert.equal(partMarker('dir/Some.Film.Disc.1.ass').part, 1);
assert.equal(partMarker('Some.Film.1994.srt'), null);
assert.equal(partMarker('Apartment.3.srt'), null, 'not inside a word');
assert.deepEqual(onsetFit(english, zh), { all: 1, block: 1 });
assert.ok(onsetFit(english, zh.map((c, i) => (i >= 200 ? { ...c, start: c.start + 1500 } : c))).block < 0.6, 'one bad stretch shows');
assert.equal(findHoles(merged(zh.slice(0, 200)), zh.slice(0, 200)).length, 1);
assert.equal(findHoles(merged(zh.filter((_, i) => i % 9)), zh.filter((_, i) => i % 9)).length, 0, 'short gaps are not holes');

// addParts with the alignment given.
const file = (id, cues, { kind = 'in-sync', ...more } = {}) => ({ id, hash: id, byId: true, flags: {}, fileName: `${id}.srt`, cues, alignment: { cues, timing: { kind } }, ...more });
const log = [];
const go = (main, other, more = {}) => {
  log.length = 0;
  return addParts({ out: merged(main.cues), best: main, others: [other], refCues: english, log: (l) => log.push(l), ...more });
};
const first = zh.slice(0, 200);
const second = zh.slice(200);

// Two halves with nothing in common.
let r = await go(file('a', first), file('b', second));
assert.equal(withChinese(r.cues), N);
assert.equal(r.main.length, N);
assert.match(log.join(), /200 English line\(s\) of a missing part added from b \(listed for this title/);
assert.deepEqual(r.cues.slice(0, 200), merged(first).slice(0, 200), 'lines that had Chinese stay');
// Found by name only, with nothing else to show: not used.
r = await go(file('a', first), file('b', second, { byId: false }));
assert.equal(withChinese(r.cues), 200);
// Unless the names say they are two parts of one release.
r = await go(file('a', first, { fileName: 'Film.CD1.srt' }), file('b', second, { byId: false, fileName: 'Film.CD2.srt' }));
assert.equal(withChinese(r.cues), N);
assert.match(log.join(), /another part of the same release/);
r = await go(file('a', first, { fileName: 'Film.CD1.srt' }), file('b', second, { byId: false, fileName: 'Other.CD2.srt' }));
assert.equal(withChinese(r.cues), 200);
// Timing that only fits piece by piece, or loosely: never.
r = await go(file('a', first, { fileName: 'F.CD1.srt' }), file('b', second, { kind: 'drift', fileName: 'F.CD2.srt' }));
assert.equal(withChinese(r.cues), 200);
r = await go(file('a', first), file('b', second.map((c, i) => (i % 2 ? { ...c, start: c.start + 1500, end: c.end + 1500 } : c))));
assert.equal(withChinese(r.cues), 200);
r = await go(file('a', first, { kind: 'drift' }), file('b', second));
assert.equal(withChinese(r.cues), 200);
// Machine translation and forced-subtitle files are no parts; a first-CD flag is.
for (const more of [{ ai: 'x' }, { flags: { foreignPartsOnly: true } }]) assert.equal(withChinese((await go(file('a', first), file('b', second, more))).cues), 200);
assert.equal(withChinese((await go(file('a', first), file('b', second, { flags: { multiPart: true } }))).cues), N);

// One file skips a whole scene: shared lines on both sides are the evidence.
const skipping = zh.filter((_, i) => i < 100 || i >= 200);
r = await go(file('a', skipping), file('b', zh, { byId: false }));
assert.equal(withChinese(r.cues), N);
assert.match(log.join(), /agrees where the two meet/);
// The same timing with other lines: another film, whatever it is listed as.
r = await go(file('a', skipping), file('b', elsewhere));
assert.equal(withChinese(r.cues), 300);
// Agreeing on one side of the scene only is not enough.
r = await go(file('a', skipping), file('b', zh.map((c, i) => (i >= 200 ? elsewhere[i] : c))));
assert.equal(withChinese(r.cues), 300);
// Adverts and credits stay out.
r = await go(file('a', first), file('b', second.map((c, i) => (i === 5 ? { ...c, text: '字幕组 www.example.com' } : c))));
assert.equal(withChinese(r.cues), N - 1);

// The whole run, with providers mocked.
let served = {};
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  const json = (o) => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json' } });
  if (u.host === 'v3-cinemeta.strem.io') return json({ meta: { name: 'Film', releaseInfo: '1994', country: 'United States' } });
  if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/subtitles')) {
    const isEn = u.searchParams.get('languages') === 'en';
    const data = Object.keys(served).filter((n) => (n === 'en') === isEn).map((n) => ({ attributes: { subtitle_id: n, language: isEn ? 'en' : 'zh-cn', download_count: 10, release: 'Film', files: [{ file_id: n, file_name: `Film.${n}.srt` }] } }));
    return json({ data });
  }
  if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/download')) return json({ link: `https://dl.example/${JSON.parse(opts.body).file_id}` });
  if (u.host === 'dl.example') return new Response(toSrt(served[u.pathname.slice(1)]));
  throw new Error(`unexpected request: ${u.host}`);
};
const whole = async (files) => {
  served = { en: english, ...files };
  const lines = [];
  const result = await run({ imdbId: 'tt0000001', translate: false, log: (l) => lines.push(l) });
  return { result, lines: lines.join('\n') };
};
let w = await whole({ skip: skipping, scene: zh.slice(80, 230) });
assert.match(w.lines, /100 English line\(s\) of a missing part added from opensubtitles:scene/);
assert.ok(zh.every((c) => w.result.srt.includes(c.text)), w.lines);
assert.equal(w.result.chosen.id, 'opensubtitles:skip');

if (findAlass()) {
  // CD2 starts again at 0:00; alass finds where it belongs.
  const offset = second[0].start - 2000;
  w = await whole({ CD1: first, CD2: second.map((c) => ({ ...c, start: c.start - offset, end: c.end - offset })) });
  assert.match(w.lines, /English line\(s\) of a missing part added/);
  assert.ok(zh.every((c) => w.result.srt.includes(c.text)), w.lines);
} else {
  console.log('parts: alass not found, CD1/CD2 run skipped');
}
console.log('parts: all assertions passed');
