// The Cinema add-on's YouTube dramas: ids, the import tool, and a subtitle made
// from a saved track (mocked search and translator). Run: node test/youtube.js
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync, gunzipSync } from 'node:zlib';
import * as OpenCC from 'opencc-js';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-youtube-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
process.env.TRACKS_DIR = path.join(DATA, 'tracks');
process.env.PREFETCH_NEXT_EPISODE = 'false';
process.env.NEXT_ENTRY = '';
process.env.LARGE_CHINESE = '';
process.env.ENTRY_TRADITIONAL = '';
process.env.ENTRY_PINYIN = '';
process.env.ENTRY_JYUTPING = '';
process.env.SUBTITLE_LANG = '';
process.env.SUBTITLE_LABEL = '';
process.env.ANSWER_WAIT_MS = '30000';
process.env.ANSWER_WAIT_MOBILE_MS = '30000';
process.env.TRANSLATE_MONTHLY_LIMIT_USD = '';
process.env.CONSISTENT_NAMES = 'false';
process.env.TO_SIMPLIFIED = '';
process.env.ZHSUB_URL = '';
process.env.ADDON_TOKEN = 'tok';
process.env.SUB_WAIT_MS = '30000';
for (const k of ['OPENSUBTITLES_API_KEY', 'SUBDL_API_KEY', 'ASSRT_TOKEN', 'DEEPL_API_KEY', 'WYZIE_API_KEY', 'SUBSOURCE_API_KEY']) process.env[k] = '';
// Translation counts as set up; the translator itself is replaced below.
process.env.ANTHROPIC_API_KEY = 'test';
mkdirSync(process.env.RESULTS_DIR, { recursive: true });

const { config } = await import('../src/config.js');
const { mockSubs } = await import('./mock-subs.js');
const { parseVideoId, videoKey } = await import('../src/episode.js');
const youtube = await import('../src/youtube.js');
const jobs = await import('../src/jobs.js');
const { buildAddon, requestContext, manifest } = await import('../src/addon.js');
const { parse } = await import('../src/subtitle.js');
const { app } = await import('../bin/server.js');

const m = mockSubs();
// An episode is searched by the show's number (parent_imdb_id); the mock knows imdb_id.
const mocked = globalThis.fetch;
globalThis.fetch = (url, opts) => {
  const u = new URL(url);
  const parent = u.searchParams.get('parent_imdb_id');
  if (parent) u.searchParams.set('imdb_id', parent);
  return mocked(u.toString(), opts);
};
const IMDB = 11748426;
m.titles.set(IMDB, ['EN']);
let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};

// The Chinese lines and timing of test/mock-subs.js, whose English file is
// therefore in step with `fitting` and not with `otherCut`.
const zh = ['你好，我们走吧。', '这个地方真的很安静。', '他说他会回来的。'];
const fitting = Array.from({ length: 300 }, (_, i) => [5000 + i * 4000 + ((i * 7919) % 1900), 1500, zh[i % 3]]);
const otherCut = Array.from({ length: 300 }, (_, i) => [5000 + i * 7000 + ((i * 4001) % 3900), 1500, zh[i % 3]]);

const tool = fileURLToPath(new URL('../bin/import-tracks.js', import.meta.url));
let imports = 0;
function importTracks(shows, ...flags) {
  const file = path.join(DATA, `import-${++imports}.json.gz`);
  writeFileSync(file, gzipSync(JSON.stringify({ version: 1, shows })));
  return spawnSync(process.execPath, [tool, file, ...flags], { encoding: 'utf8', env: process.env });
}
const episode = (cues) => ({ video: 'abc', lang: 'zh-HK', cues });
const show = (episodes, imdb = `tt${IMDB}`) => ({ name: 'Mock Drama', year: '1999', imdb, episodes });
const stored = (id) => JSON.parse(gunzipSync(readFileSync(youtube.trackFile(id))).toString('utf8'));
const results = () => readdirSync(process.env.RESULTS_DIR);

const logs = [];
const addon = buildAddon((l) => logs.push(l));
const ask = (id) => requestContext.run({ baseUrl: 'https://s.test' }, () => addon.get('subtitles', 'series', id, { filename: 'videoplayback.mp4' }));
const made = async (id) => {
  const saved = await jobs.savedResult(parseVideoId(id), null);
  assert.ok(saved, `nothing saved for ${id}\n${logs.join('\n')}`);
  return { ...saved, cues: parse(saved.srt) };
};
let asked = [];
const fakeTranslator = async (cues, { title }) => {
  asked.push({ count: cues.length, title });
  return { lines: cues.map((c, i) => `line ${i}`), engine: 'fake' };
};
youtube.setTranslator(fakeTranslator);

await test('both kinds of id; anything else stays refused', () => {
  assert.deepEqual(manifest.idPrefixes, ['tt', 'kitsu:', 'mal:', 'huayu-']);
  assert.deepEqual(parseVideoId('huayu-t1358:1:4'), { imdbId: 'huayu-t1358', season: 1, episode: 4 });
  assert.deepEqual(parseVideoId('huayu-bao1995atv:1:4'), { imdbId: 'huayu-bao1995atv', season: 1, episode: 4 });
  assert.equal(videoKey(parseVideoId('huayu-t1358:1:4')), 'huayu-t1358:1:4');
  assert.deepEqual(parseVideoId('tt0412142:1:6'), { imdbId: 'tt0412142', season: 1, episode: 6 });
  for (const bad of ['huayu-t1358', 'huayu-../x:1:1', 'huayu-T1:1:1', 'huayu-t1:1:x', 'huayu-t1:1:1:1', 'other:1:1']) {
    assert.equal(parseVideoId(bad), null, bad);
  }
});

await test('a track becomes cues: sorted, joined, overlaps cut, repeats and empty ones dropped', () => {
  assert.deepEqual(youtube.trackCues([[5000, 3000, 'b'], [1000, 6000, 'a\n c'], [5000, 2000, 'b'], [9000, 1000, '  '], 'junk', [12000, -1, 'x']]), [
    { start: 1000, end: 5000, text: 'a c' },
    { start: 5000, end: 8000, text: 'b' },
  ]);
});

await test('import: --dry writes nothing; bad ids are skipped; importing again merges by episode', () => {
  const dry = importTracks({ 'huayu-t1': show({ '1:1': episode(fitting) }) }, '--dry');
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /Would import 1 show\(s\), 1 episode\(s\), 300 cues/);
  assert.equal(existsSync(youtube.trackFile('huayu-t1')), false);

  const first = importTracks({
    'huayu-t1': show({ '1:1': episode([[0, 1000, 'old one']]), '1:2': episode([[0, 1000, 'two']]), 'x': episode([[0, 1, 'x']]) }),
    'huayu-../evil': show({ '1:1': episode(fitting) }),
    'tt0111161': show({ '1:1': episode(fitting) }),
  });
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /Imported 1 show\(s\), 2 episode\(s\), 2 cues/);
  assert.match(first.stdout, /"huayu-\.\.\/evil": not a show id/);
  assert.match(first.stdout, /"tt0111161": not a show id/);
  assert.match(first.stdout, /"x": not an episode number/);
  assert.deepEqual(readdirSync(process.env.TRACKS_DIR), ['huayu-t1.json.gz']);

  const again = importTracks({ 'huayu-t1': show({ '1:1': episode([[0, 1000, 'new one']]), '1:2': episode([]), '1:3': episode([[0, 1000, 'three']]) }, null) });
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /huayu-t1 1:2: no cues/);
  const s = stored('huayu-t1');
  assert.deepEqual(Object.keys(s.episodes).sort(), ['1:1', '1:2', '1:3']);
  assert.equal(s.episodes['1:1'].cues[0][2], 'new one');
  assert.equal(s.episodes['1:2'].cues[0][2], 'two');
  assert.equal(s.imdb, `tt${IMDB}`, 'a later file without the number keeps it');

  writeFileSync(path.join(DATA, 'broken.gz'), 'not gzip');
  assert.equal(spawnSync(process.execPath, [tool, path.join(DATA, 'broken.gz')], { env: process.env }).status, 1);
});

await test('no saved track: an empty list kept an hour, no search, nothing saved', async () => {
  for (const id of ['huayu-none:1:1', 'huayu-t1:1:9']) {
    assert.deepEqual(await ask(id), { subtitles: [], cacheMaxAge: 3600 });
    assert.deepEqual(await jobs.ensure(parseVideoId(id), null, () => {}), { ok: false, error: 'no saved track', retryInMs: 3600000 });
  }
  assert.deepEqual(m.searches, []);
  assert.deepEqual(results(), []);
});

await test('a track with fitting English is merged in the Chinese timing, listed without alt or try-next', async () => {
  importTracks({ 'huayu-t2': show({ '1:4': episode(fitting) }) });
  const res = await ask('huayu-t2:1:4');
  assert.deepEqual(res.subtitles.map((s) => s.id), ['bilingual-large-huayu-t2:1:4', 'bilingual-huayu-t2:1:4']);
  assert.deepEqual(res.subtitles.map((s) => s.label), ['Chinese-English (large Chinese)', 'Chinese-English']);
  assert.equal(res.subtitles[1].url, 'https://s.test/sub/huayu-t2_1_4/_/Chinese-English.zh.srt');
  assert.equal(res.cacheMaxAge, 6 * 3600);
  const saved = await made('huayu-t2:1:4');
  assert.equal(saved.mode, 'merged', logs.join('\n'));
  assert.deepEqual(saved.cues.map((c) => [c.start, c.end]), fitting.map(([s, d]) => [s, s + d]));
  assert.equal(saved.cues[1].text, `${zh[1]}\nThis place is really quiet.`);
  assert.equal(asked.length, 0);
  assert.deepEqual(await jobs.ensureNext(parseVideoId('huayu-t2:1:4'), null, () => {}), { ok: false });
});

await test('English of another cut is refused and the track is translated', async () => {
  importTracks({ 'huayu-t3': show({ '1:1': episode(otherCut) }) });
  asked = [];
  logs.length = 0;
  await ask('huayu-t3:1:1');
  const saved = await made('huayu-t3:1:1');
  assert.equal(saved.mode, 'translated', logs.join('\n'));
  assert.match(logs.join('\n'), /not used opensubtitles:\d+/);
  assert.deepEqual(asked, [{ count: 300, title: 'Mock Drama' }]);
  assert.deepEqual(saved.cues.map((c) => [c.start, c.end]), [[0, 2500], ...otherCut.map(([s, d]) => [s, s + d])]);
  assert.equal(saved.cues[0].text, '[Machine-translated English]');
  assert.equal(saved.cues[1].text, `${zh[0]}\nline 0`);
});

await test('over the monthly limit, a failed translation or none set up: Chinese only, saved as degraded', async () => {
  const limit = Object.assign(new Error('monthly translation limit reached'), { code: 'TRANSLATE_LIMIT' });
  const cases = [
    ['huayu-limit', async () => { throw limit; }],
    ['huayu-fails', async () => { throw new Error('boom'); }],
    ['huayu-short', async () => ({ lines: ['only one'], engine: 'fake' })],
    ['huayu-off', fakeTranslator],
  ];
  for (const [id, translator] of cases) {
    importTracks({ [id]: show({ '1:1': episode(fitting) }, null) });
    youtube.setTranslator(translator);
    config.translate.monthlyLimitUsd = id === 'huayu-off' ? 0 : null;
    asked = [];
    const res = await ask(`${id}:1:1`);
    assert.equal(res.subtitles.length, 2, id);
    const saved = await made(`${id}:1:1`);
    assert.deepEqual([saved.mode, saved.degraded, saved.cues.length, saved.cues[0].text], ['chinese-only', true, 300, zh[0]], id);
    assert.equal(asked.length, 0, id);
  }
  config.translate.monthlyLimitUsd = null;
  youtube.setTranslator(fakeTranslator);
});

await test('Chinese only because the translation failed: a later play tries it again, once', async () => {
  const video = parseVideoId('huayu-fails:1:1');
  const meta = path.join(process.env.RESULTS_DIR, `${jobs.jobKey(video, null)}.meta.json`);
  const age = () => writeFileSync(meta, JSON.stringify({ ...JSON.parse(readFileSync(meta, 'utf8')), at: 1 }));
  assert.equal((await made('huayu-fails:1:1')).mode, 'chinese-only');
  asked = [];
  // Tried a moment ago: left alone.
  assert.equal(await jobs.refreshIfStale(video, null, () => {}), false);
  assert.equal(asked.length, 0);
  age();
  assert.equal(await jobs.refreshIfStale(video, null, () => {}), true);
  assert.equal(asked.length, 1);
  assert.equal((await made('huayu-fails:1:1')).mode, 'translated');
  // It has English now: a later rebuild does not translate again.
  age();
  await jobs.refreshIfStale(video, null, () => {});
  assert.equal(asked.length, 1);
  assert.equal((await made('huayu-fails:1:1')).mode, 'translated');
});

await test('no IMDb number: no search; a first line at the start carries the note', async () => {
  importTracks({ 'huayu-named': show({ '1:1': episode([[1000, 1000, zh[0]], [4000, 1000, zh[1]]]) }, null) });
  const before = m.searches.length;
  await ask('huayu-named:1:1');
  const saved = await made('huayu-named:1:1');
  assert.equal(m.searches.length, before);
  assert.equal(saved.cues[0].text, `${zh[0]}\n[Machine-translated English] line 0`);
});

await test('a Traditional track is shown in Simplified', async () => {
  const traditional = OpenCC.Converter({ from: 'cn', to: 't' });
  importTracks({ 'huayu-trad': show({ '1:1': episode(fitting.map(([s, d, t]) => [s, d, traditional(t)])) }) });
  await ask('huayu-trad:1:1');
  const saved = await made('huayu-trad:1:1');
  assert.equal(saved.cues[0].text.split('\n')[0], zh[0]);
});

await test('the next episode comes from the saved tracks and is never translated ahead', async () => {
  importTracks({
    'huayu-next': show({ '1:1': episode(fitting), '1:2': episode(fitting), '2:1': episode(fitting) }),
    'huayu-ahead': show({ '1:1': episode(fitting), '1:2': episode(fitting) }, null),
  });
  assert.deepEqual(await youtube.nextTrack(parseVideoId('huayu-next:1:1')), parseVideoId('huayu-next:1:2'));
  assert.deepEqual(await youtube.nextTrack(parseVideoId('huayu-next:1:2')), parseVideoId('huayu-next:2:1'));
  assert.equal(await youtube.nextTrack(parseVideoId('huayu-next:2:1')), null);
  config.prefetchNextEpisode = true;
  asked = [];
  await ask('huayu-next:1:1');
  await jobs.prefetchSettled();
  assert.equal((await made('huayu-next:1:2')).mode, 'merged', logs.join('\n'));
  await ask('huayu-ahead:1:1');
  await jobs.prefetchSettled();
  assert.equal(await jobs.savedResult(parseVideoId('huayu-ahead:1:2'), null), null);
  assert.equal(asked.length, 1, 'only the episode asked for');
  config.prefetchNextEpisode = false;
});

await test('the file link serves it, the status page names what was translated, a rebuild keeps it', async () => {
  const srv = await new Promise((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  const get = async (p) => (await fetch(`http://127.0.0.1:${srv.address().port}/tok/${p}`)).text();
  try {
    const video = parseVideoId('huayu-t3:1:1');
    const saved = await made('huayu-t3:1:1');
    assert.equal(await get('sub/huayu-t3_1_1/_/Chinese-English.zh.srt'), saved.srt);
    assert.match(await get('sub/huayu-none_1_1/_/Chinese-English.zh.srt'), /No Chinese subtitles were found/);
    const page = await get('status');
    assert.match(page, /Chinese: the saved YouTube track/);
    assert.match(page, /English: machine translation by fake/);
    assert.doesNotMatch(page, /Chinese: machine translation/);
    // Built over a week ago: rebuilt in the background, without translating.
    const meta = path.join(process.env.RESULTS_DIR, `${jobs.jobKey(video, null)}.meta.json`);
    writeFileSync(meta, JSON.stringify({ ...JSON.parse(readFileSync(meta, 'utf8')), at: 1 }));
    asked = [];
    assert.equal(await jobs.refreshIfStale(video, null, () => {}), false);
    assert.equal(asked.length, 0);
    assert.equal((await made('huayu-t3:1:1')).srt, saved.srt);
  } finally {
    srv.close();
  }
});

await test("Nuvio's TV app: the normal entry first, whose link waits for the translation over 3 tries", async () => {
  const { isNuvioTv } = await import('../src/stats.js');
  for (const [ua, want] of [['Nuvio/1.1.1', true], ['NuvioTV/1.2.0', true], ['NuvioMobile/1.1.0', false], ['Nuvio/1 CFNetwork/1568 Darwin/24', false], ['okhttp/4.12.0', false], ['', false]]) assert.equal(isNuvioTv(ua), want, ua);
  importTracks({ 'huayu-tv': show({ '1:1': episode(fitting), '1:2': episode(fitting), '1:3': episode(fitting) }, null) });
  let finish;
  youtube.setTranslator((cues) => new Promise((r) => { finish = () => r({ engine: 'fake', lines: cues.map((_, i) => `line ${i}`) }); }));
  const srv = await new Promise((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  const link = (ep, name) => `http://127.0.0.1:${srv.address().port}/tok/sub/huayu-tv_1_${ep}/_/${name}`;
  const get = async (url, from = '192.0.2.1') => { const r = await fetch(url, { headers: { 'x-forwarded-for': from } }); return [r.status, r.headers.get('cache-control'), await r.text()]; };
  const old = [config.subWaitMs, config.subHoldMs, config.answerWaitMobileMs];
  [config.subWaitMs, config.subHoldMs, config.answerWaitMobileMs] = [50, 250, 50];
  try {
    const list = await requestContext.run({ baseUrl: 'https://s.test', userAgent: 'Nuvio/1.1.1' }, () => addon.get('subtitles', 'series', 'huayu-tv:1:1', {}));
    assert.deepEqual(list.subtitles.map((s) => s.url), ['https://s.test/sub/huayu-tv_1_1/_/Chinese-English.wait.zh.srt', 'https://s.test/sub/huayu-tv_1_1/_/Chinese-English.large.zh.ass']);
    const wait = link(1, 'Chinese-English.wait.zh.srt');
    // Any other player: at once, the Chinese alone with a note.
    const [, usualCache, usual] = await get(link(1, 'Chinese-English.zh.srt'));
    assert.equal(usualCache, 'no-store');
    assert.match(usual, /The English is still being made/);
    assert.ok(parse(usual).some((c) => c.text === zh[0]));
    // Two blank tries, which the app takes for failed ones, then the same as above.
    for (let round = 0; round < 2; round++) {
      for (let n = 0; n < 2; n++) assert.match((await get(wait))[2], /^\n+$/, `round ${round}, try ${n + 1}`);
      const [status, cache, text] = await get(wait);
      assert.deepEqual([status, cache, text.trimStart()], [200, 'no-store', usual]);
    }
    // Another viewer has three tries of their own.
    for (let n = 0; n < 2; n++) await get(wait);
    assert.match((await get(wait, '192.0.2.2'))[2], /^\n+$/);
    assert.match((await get(wait))[2], /The English is still being made/);
    // Done during a try: that try gets the finished subtitle, behind the blank lines.
    setTimeout(() => finish(), 100);
    const [, , text] = await get(wait);
    assert.match(text, /^\n+1\n/);
    assert.equal(text.trimStart(), (await made('huayu-tv:1:1')).srt);
    assert.equal(parse(text)[1].text, `${zh[0]}\nline 0`);
    // Done before it was asked for: at once, and it may be kept.
    const [, cache, ready] = await get(wait);
    assert.deepEqual([cache, ready], ['max-age=3600', text.trimStart()]);
    // A try the app gave up itself does not count as one of the three.
    const other = link(2, 'Chinese-English.wait.zh.srt');
    await assert.rejects(fetch(other, { signal: AbortSignal.timeout(120), headers: { 'x-forwarded-for': '192.0.2.1' } }).then((r) => r.text()));
    for (let n = 0; n < 2; n++) assert.match((await get(other))[2], /^\n+$/);
    assert.match((await get(other))[2], /The English is still being made/);
    finish();
  } finally {
    [config.subWaitMs, config.subHoldMs, config.answerWaitMobileMs] = old;
    youtube.setTranslator(fakeTranslator);
    srv.close();
  }
});

await test('the translation is told the show and the language spoken', async () => {
  importTracks({ 'huayu-spoken': show({ '1:1': episode(fitting) }, null), 'huayu-t9140': show({ '1:1': episode(fitting) }, null) });
  const told = [];
  youtube.setTranslator(async (cues, { show: id, spoken }) => { told.push([id, spoken]); return { engine: 'fake', lines: cues.map((_, i) => `line ${i}`) }; });
  try {
    await ask('huayu-spoken:1:1');
    await ask('huayu-t9140:1:1');
  } finally {
    youtube.setTranslator(fakeTranslator);
  }
  assert.deepEqual(told, [['huayu-spoken', 'cantonese'], ['huayu-t9140', 'mandarin']]);
});

await test('English is paired onto the Chinese times; a sign with no Chinese gets its own cue', () => {
  const { cues, share } = youtube.pairEnglish(
    [{ start: 0, end: 2000, text: 'a' }, { start: 2000, end: 4000, text: 'b' }, { start: 9000, end: 10000, text: 'c' }],
    [{ start: 100, end: 3900, text: 'one long\nline' }, { start: 6000, end: 7000, text: 'SIGN' }],
  );
  assert.deepEqual(cues, [
    { start: 0, end: 2000, text: 'a\none long line' },
    { start: 2000, end: 4000, text: 'b\none long line' },
    { start: 6000, end: 7000, text: 'SIGN' },
    { start: 9000, end: 10000, text: 'c' },
  ]);
  assert.equal(share, 2 / 3);
});

await test('an English line over three Chinese cues shows under all three', () => {
  const zh6 = [0, 1, 2, 3, 4, 5].map((i) => ({ start: i * 1000, end: (i + 1) * 1000, text: `z${i}` }));
  const { cues, share } = youtube.pairEnglish(zh6, [{ start: 0, end: 3000, text: 'first' }, { start: 3000, end: 6000, text: 'second' }]);
  assert.deepEqual(cues.map((c) => c.text), ['z0\nfirst', 'z1\nfirst', 'z2\nfirst', 'z3\nsecond', 'z4\nsecond', 'z5\nsecond']);
  assert.equal(share, 1);
});

const { SHOW_IMDB } = await import('../src/youtube-shows.js');
const tidied = (...texts) => youtube.tidyTrack(texts.map((text, i) => ({ start: i * 1000, end: i * 1000 + 900, text }))).map((c) => c.text);

await test('tidy: half-width punctuation next to Chinese becomes full-width', () => {
  assert.deepEqual(tidied('你好, 我们走', '真的?', '阿明, Tina来了', 'Tina, 你好', '他说…, 好'), ['你好，我们走', '真的？', '阿明，Tina来了', 'Tina，你好', '他说…，好']);
});

await test('tidy: English inside a Chinese line, numbers and English lines keep their punctuation', () => {
  assert.deepEqual(tidied('YES, SIR 长官', '有1,000元', 'What, me?'), ['YES, SIR 长官', '有1,000元', 'What, me?']);
});

await test('tidy: small forms, full-width letters, runs of wide spaces and tabs', () => {
  assert.deepEqual(tidied('好﹐走﹑来︰看﹗', '看Ａ座ｂ９', '再见\u3000\u3000\u3000再见', '指挥,\t派驻'), ['好，走、来：看！', '看A座b9', '再见\u3000再见', '指挥，派驻']);
});

await test('tidy: only a cue of shapes goes; one character, lyrics and a web address stay', () => {
  const texts = ['好', '？', '（你好）', 'John.com上市'];
  assert.deepEqual(tidied('▂', ...texts), texts);
});

await test('tidy: a cue under 0.3 s is held to 0.5 s, never past the next start; starts stay', () => {
  const at = (cues) => youtube.tidyTrack(cues.map(([start, end]) => ({ start, end, text: '好' }))).map((c) => [c.start, c.end]);
  assert.deepEqual(at([[0, 100], [2000, 2100], [2400, 2450], [2450, 3000], [5000, 5300]]), [[0, 500], [2000, 2400], [2400, 2450], [2450, 3000], [5000, 5300]]);
});

await test('a read track is tidied and written the Mainland way; the saved file stays', async () => {
  const lines = ['你看著甚麼, 這裡很著名', '▂'];
  importTracks({ 'huayu-tidy': show({ '1:1': episode([[1000, 900, lines[0]], [3000, 900, lines[1]], [5000, 900, '我們走了'], [7000, 900, '這個地方真的很安靜，他說他會回來的。']]) }) });
  const cues = await youtube.chineseCues(parseVideoId('huayu-tidy:1:1'), () => {});
  assert.deepEqual(cues.map((c) => c.text), ['你看着什么，这里很著名', '我们走了', '这个地方真的很安静，他说他会回来的。']);
  assert.equal(stored('huayu-tidy').episodes['1:1'].cues[0][2], lines[0]);
});

await test('every number in the show map is an IMDb number of a Cinema show', () => {
  for (const [id, imdb] of Object.entries(SHOW_IMDB)) {
    assert.match(id, /^huayu-[a-z0-9]+$/);
    assert.match(imdb, /^tt\d{7,8}$/);
  }
});

await test('the show map gives a missing IMDb number, and never replaces one', async () => {
  const searchOnly = (id) => youtube.runYouTube({ imdbId: id, season: 1, episode: 1, translate: false, log: () => {} });
  importTracks({ 'huayu-mapped': show({ '1:1': episode(fitting) }, null), 'huayu-own': show({ '1:1': episode(fitting) }) });
  assert.equal((await searchOnly('huayu-mapped')).mode, 'would-translate');
  SHOW_IMDB['huayu-mapped'] = `tt${IMDB}`;
  SHOW_IMDB['huayu-own'] = 'tt9999999';
  try {
    assert.equal((await searchOnly('huayu-mapped')).mode, 'merged');
    assert.equal((await searchOnly('huayu-own')).mode, 'merged');
  } finally {
    delete SHOW_IMDB['huayu-mapped'];
    delete SHOW_IMDB['huayu-own'];
  }
});

console.log(`\n${passed} passed`);
process.exit(0);
