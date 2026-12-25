// Checks for the add-on's answer to a player: which entries it lists, for which
// ids, and how long the player may keep the answer. Saved results are put in a
// temp folder by hand, so nothing touches the network. Run: node test/addon.js
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-addon-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
process.env.SUBTITLE_LANG = 'chi-test';
process.env.ANSWER_WAIT_MS = '200';
process.env.ANSWER_WAIT_MOBILE_MS = '5000';
// Next-episode prefetch would look the series up on Cinemeta; its own checks turn it on.
process.env.PREFETCH_NEXT_EPISODE = 'false';
// The large-Chinese entry is on by default; its own checks turn it on.
process.env.LARGE_CHINESE = 'false';
// So is the "try next" entry; its own checks turn it on.
process.env.NEXT_ENTRY = 'false';
// Only OpenSubtitles (mocked) searches; keys in a local .env must not leak in.
for (const k of ['OPENSUBTITLES_API_KEY', 'SUBDL_API_KEY', 'ASSRT_TOKEN', 'DEEPL_API_KEY', 'ANTHROPIC_API_KEY', 'WYZIE_API_KEY', 'SUBSOURCE_API_KEY']) process.env[k] = '';
mkdirSync(process.env.RESULTS_DIR, { recursive: true });

const { buildAddon, requestContext, manifest, SUB_FILE_NAME, ALT_FILE_NAME } = await import('../src/addon.js');
const { jobKey } = await import('../src/jobs.js');
const { parseVideoId } = await import('../src/episode.js');

const addon = buildAddon(() => {});
const ask = (type, id, extra = {}, baseUrl = 'https://subs.example.test/tok') =>
  requestContext.run({ baseUrl }, () => addon.get('subtitles', type, id, extra));

// A saved result counts as checked against the video, so that its label is bare;
// `timing: null` is one that was never checked.
const CHECKED = { ruler: 'own', ok: true, share: 0.9, points: [{ atMs: 0, offMs: 0, share: 0.9 }], speed: 1 };
const save = (id, filename, { alt = false, fail = null, error = null, timing = CHECKED } = {}) => {
  const key = jobKey(parseVideoId(id), filename);
  const dir = process.env.RESULTS_DIR;
  if (fail) writeFileSync(path.join(dir, `${key}.fail.json`), JSON.stringify({ at: Date.now(), error: error ?? 'x', ttlMs: fail }));
  else writeFileSync(path.join(dir, `${key}.srt`), '1\n00:00:01,000 --> 00:00:02,000\nHi\n');
  if (alt) writeFileSync(path.join(dir, `${key}.alt.srt`), '1\n00:00:02,000 --> 00:00:03,000\nHi\n');
  // built just now: no background rebuild
  if (!fail) writeFileSync(path.join(dir, `${key}.meta.json`), JSON.stringify({ at: Date.now(), degraded: false, timing }));
};

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};

await test('the manifest asks for subtitles of movies, series and anime ids', () => {
  assert.deepEqual(manifest.resources, ['subtitles']);
  assert.deepEqual(manifest.types, ['movie', 'series', 'anime']);
  assert.deepEqual(manifest.idPrefixes, ['tt', 'kitsu:', 'mal:', 'huayu-']);
});

await test('a saved movie subtitle is listed once, with a link ending in the readable file name', async () => {
  save('tt0111161', null);
  const res = await ask('movie', 'tt0111161');
  assert.equal(res.subtitles.length, 1);
  const [s] = res.subtitles;
  assert.equal(s.lang, 'chi-test');
  assert.equal(s.url, `https://subs.example.test/tok/sub/tt0111161/_/${SUB_FILE_NAME}`);
  assert.equal(res.cacheMaxAge, 6 * 3600, 'a finished list may be kept for 6 hours');
  assert.equal(res.noStore, undefined);
});

await test('SUBTITLE_LANG as a code is the lang; the default code is zho; a non-code SUBTITLE_LANG becomes the label', async () => {
  const env = { lang: process.env.SUBTITLE_LANG, label: process.env.SUBTITLE_LABEL };
  const load = async (lang, label) => {
    if (lang === undefined) delete process.env.SUBTITLE_LANG; else process.env.SUBTITLE_LANG = lang;
    if (label === undefined) delete process.env.SUBTITLE_LABEL; else process.env.SUBTITLE_LABEL = label;
    // a fresh copy of the module, read with these settings
    const { config: c } = await import(`../src/config.js?${Math.random()}`);
    return [c.subtitleLang, c.subtitleLabel];
  };
  try {
    assert.deepEqual(await load(undefined, undefined), ['zho', 'Chinese-English'], 'defaults');
    assert.deepEqual(await load('Chinese-English', undefined), ['zho', 'Chinese-English'], 'the VPS setting');
    assert.deepEqual(await load('中英双语', undefined), ['zho', '中英双语']);
    assert.deepEqual(await load('zh-cn', undefined), ['zh-cn', 'Chinese-English']);
    assert.deepEqual(await load('chi', 'Bilingual'), ['chi', 'Bilingual']);
  } finally {
    await load(env.lang, env.label);
  }
});

await test('both entries carry the lang code and a label; the second says it is the alternative timing', async () => {
  save('tt0903747:1:2', null, { alt: true });
  const res = await ask('series', 'tt0903747:1:2');
  assert.equal(res.subtitles.length, 2);
  assert.equal(res.subtitles[0].lang, 'chi-test');
  assert.equal(res.subtitles[1].lang, 'chi-test');
  assert.equal(res.subtitles[0].label, 'Chinese-English');
  assert.equal(res.subtitles[1].label, 'Chinese-English (alt timing)');
});

await test('an episode link writes the id with underscores and carries the file name', async () => {
  save('tt0412142:1:6', 'House.S01E06.720p.mkv');
  const res = await ask('series', 'tt0412142:1:6', { filename: 'House.S01E06.720p.mkv' });
  const name = Buffer.from('House.S01E06.720p.mkv').toString('base64url');
  assert.equal(res.subtitles[0].url, `https://subs.example.test/tok/sub/tt0412142_1_6/${name}/${SUB_FILE_NAME}`);
});

await test('a second timing is listed as a second entry', async () => {
  save('tt0903747:1:1', null, { alt: true });
  const res = await ask('series', 'tt0903747:1:1');
  assert.equal(res.subtitles.length, 2);
  assert.equal(res.subtitles[0].id, 'bilingual-tt0903747:1:1');
  assert.equal(res.subtitles[1].id, 'bilingual-alt-tt0903747:1:1');
  assert.ok(res.subtitles[1].url.endsWith(`/${ALT_FILE_NAME}`));
  assert.equal(res.subtitles[1].lang, res.subtitles[0].lang);
});

await test('the link follows the address the player used', async () => {
  save('tt0111161', null);
  const res = await ask('movie', 'tt0111161', {}, 'http://192.168.1.5:7000/tok');
  assert.ok(res.subtitles[0].url.startsWith('http://192.168.1.5:7000/tok/sub/'));
});

await test('nothing exists: an empty answer the player may keep an hour; failed for now: the usual entry, not kept', async () => {
  save('tt0000001', null, { fail: 6 * 3600 * 1000 });
  let res = await ask('movie', 'tt0000001');
  assert.deepEqual(res.subtitles, []);
  assert.equal(res.cacheMaxAge, 3600, 'capped at an hour');
  // Not empty: Nuvio's TV app hides its CC button then (owner, 2026-12-25).
  save('tt0000002', null, { fail: 5 * 60 * 1000 });
  res = await ask('movie', 'tt0000002');
  assert.deepEqual(res.subtitles.map((x) => x.id), ['bilingual-tt0000002']);
  assert.equal(res.noStore, true);
  assert.equal(res.cacheMaxAge, undefined);
});

await test('the wrong kind of id for the type, and unreadable ids, get nothing', async () => {
  assert.deepEqual((await ask('movie', 'tt0412142:1:6')).subtitles, [], 'an episode asked as a movie');
  assert.deepEqual((await ask('series', 'tt0111161')).subtitles, [], 'a movie asked as a series');
  assert.deepEqual((await ask('movie', 'tt-nope')).subtitles, []);
  assert.deepEqual((await ask('series', 'tt0412142:x:y')).subtitles, []);
});

// ---- Next-episode prefetch (v0.9-M4) ----
// A mocked series: season 1 has 3 episodes, season 2 has 2. OpenSubtitles
// finds a bilingual file for every episode, except those listed in `noChinese`
// (English only) and those in `hang` (their download never finishes until let go).
let nextId = 5000; // never reused: downloads are cached by id
const prefetchMock = async () => {
  const { config } = await import('../src/config.js');
  const { toSrt } = await import('../src/subtitle.js');
  const realFetch = globalThis.fetch;
  const zh = ['你好，我们走吧。', '这个地方真的很安静。', '他说他会回来的。'];
  const en = ['Hello, let us go.', 'This place is really quiet.', 'He said he would come back.'];
  const bilingual = toSrt(Array.from({ length: 300 }, (_, i) => ({ start: 5000 + i * 4000, end: 6500 + i * 4000, text: `${zh[i % 3]}\n${en[i % 3]}` })));
  const english = toSrt(Array.from({ length: 300 }, (_, i) => ({ start: 5000 + i * 4000, end: 6500 + i * 4000, text: en[i % 3] })));
  const json = (o) => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json' } });
  const m = { searches: [], translatorCalls: [], noChinese: new Set(), hang: new Set(), letGo: [] };
  const videos = [[1, 1], [1, 2], [1, 3], [2, 1], [2, 2]].map(([season, episode]) => ({ season, episode }));
  const files = new Map(); // file id -> { body, hangKey }

  config.opensubtitles.apiKey = 'test';
  config.translate.deeplKey = 'test-key';
  config.prefetchNextEpisode = true;
  globalThis.fetch = async (url, opts) => {
    const u = new URL(url);
    if (u.hostname === '127.0.0.1') return realFetch(url, opts);
    if (/deepl|anthropic/.test(u.host)) {
      m.translatorCalls.push(url);
      throw new Error('translator must not be called');
    }
    if (u.host === 'v3-cinemeta.strem.io') return json({ meta: { name: 'Mock Show', releaseInfo: '2020-', country: 'United States', videos } });
    if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/subtitles')) {
      const ep = `tt${u.searchParams.get('parent_imdb_id')}:${u.searchParams.get('season_number')}:${u.searchParams.get('episode_number')}`;
      const isEn = u.searchParams.get('languages') === 'en';
      if (!isEn) m.searches.push(ep);
      const s = String(u.searchParams.get('season_number')).padStart(2, '0');
      const e = String(u.searchParams.get('episode_number')).padStart(2, '0');
      if (!isEn && m.noChinese.has(ep)) return json({ data: [] });
      const id = ++nextId;
      files.set(id, { body: isEn ? english : m.noChinese.has(ep) ? english : bilingual, hangKey: m.hang.has(ep) ? ep : null });
      const lang = isEn ? 'en' : 'zh-cn';
      if (isEn && !m.noChinese.has(ep)) return json({ data: [] });
      return json({ data: [{ attributes: { subtitle_id: String(id), language: lang, download_count: 10, release: `Mock.Show.S${s}E${e}.1080p.WEB-GRP`, feature_details: { season_number: +s, episode_number: +e }, files: [{ file_id: id, file_name: `Mock.Show.S${s}E${e}.${lang}.srt` }] } }] });
    }
    if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/download')) return json({ link: `https://dl.example/${JSON.parse(opts.body).file_id}` });
    if (u.host === 'dl.example') {
      const f = files.get(Number(u.pathname.slice(1)));
      if (f.hangKey) await new Promise((r) => m.letGo.push(r));
      return new Response(f.body);
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  m.restore = () => {
    globalThis.fetch = realFetch;
    config.opensubtitles.apiKey = '';
    config.translate.deeplKey = '';
    config.prefetchNextEpisode = false;
  };
  return m;
};
const jobsApi = await import('../src/jobs.js');
const { nextEpisodeOf, nextEpisodeFilename } = await import('../src/episode.js');
const ep = (imdbId, season, episode) => ({ imdbId, season, episode });
const searchesOf = (m, key) => m.searches.filter((s) => s === key).length;
const quietLog = () => {};

await test('prefetch: the next episode and its release name are worked out from this one', () => {
  const counts = { 1: 3, 2: 2 };
  assert.deepEqual(nextEpisodeOf(ep('tt1', 1, 2), counts), ep('tt1', 1, 3));
  assert.deepEqual(nextEpisodeOf(ep('tt1', 1, 3), counts), ep('tt1', 2, 1), 'after the last of a season: episode 1 of the next');
  assert.equal(nextEpisodeOf(ep('tt1', 2, 2), counts), null, 'the last episode Cinemeta knows');
  assert.equal(nextEpisodeOf(ep('tt1', 3, 1), counts), null, 'a season Cinemeta does not know');
  assert.equal(nextEpisodeOf(ep('tt1', 1, 1), {}), null, 'Cinemeta knows nothing');
  const n = (name, from, to) => nextEpisodeFilename(name, from, to);
  assert.equal(n('Show.S01E04.1080p.WEB.H264-GRP.mkv', ep('t', 1, 4), ep('t', 1, 5)), 'Show.S01E05.1080p.WEB.H264-GRP.mkv');
  assert.equal(n('show.s01e09.720p.mkv', ep('t', 1, 9), ep('t', 1, 10)), 'show.s01e10.720p.mkv');
  assert.equal(n('Show.S01E10.1080p.mkv', ep('t', 1, 10), ep('t', 2, 1)), 'Show.S02E01.1080p.mkv', 'next season keeps the padding');
  assert.equal(n('Show 2x07 HDTV.avi', ep('t', 2, 7), ep('t', 2, 8)), 'Show 2x08 HDTV.avi');
  assert.equal(n(null, ep('t', 1, 1), ep('t', 1, 2)), null, 'no file name: none guessed');
  assert.equal(n('Show.1080p.WEB.mkv', ep('t', 1, 1), ep('t', 1, 2)), null, 'no episode number in it');
  assert.equal(n('Show.S01E03.1080p.mkv', ep('t', 1, 4), ep('t', 1, 5)), null, 'it names another episode');
  assert.equal(n('Show.S01E01E02.1080p.mkv', ep('t', 1, 1), ep('t', 1, 2)), null, 'a double episode');
  assert.equal(n('Kitchen.Nightmares.US.S09E01.Freddys.Steak.House.1080p.DSNP.WEB-DL.mkv', ep('t', 9, 1), ep('t', 9, 2)), null, 'it carries the episode title');
});

await test('prefetch: a finished episode starts exactly one prefetch for the next, which starts no other', async () => {
  const m = await prefetchMock();
  try {
    const r = await jobsApi.ensure(ep('tt0900001', 1, 1), 'Mock.Show.S01E01.1080p.WEB-GRP.mkv', quietLog);
    assert.equal(r.ok, true);
    assert.equal(await jobsApi.prefetchSettled(), true, 'the prefetch saved a result');
    const next = await jobsApi.status(jobsApi.jobKey(ep('tt0900001', 1, 2), 'Mock.Show.S01E02.1080p.WEB-GRP.mkv'));
    assert.equal(next.state, 'ready', 'saved under the next episode and the guessed release name');
    assert.equal(searchesOf(m, 'tt900001:1:2'), 1, 'one Chinese search for the next episode');
    assert.equal(await jobsApi.prefetchSettled(), null, 'no other prefetch under way');
    assert.equal(searchesOf(m, 'tt900001:1:3'), 0, 'the prefetch started no prefetch of its own');
    // The real request for that episode is answered from it at once.
    const started = Date.now();
    const res = await ask('series', 'tt0900001:1:2', { filename: 'Mock.Show.S01E02.1080p.WEB-GRP.mkv' });
    assert.ok(Date.now() - started < 150, `answered after ${Date.now() - started} ms`);
    assert.equal(res.cacheMaxAge, 6 * 3600, 'a finished list');
    // ...and, being a real request, that one prefetches episode 3.
    assert.equal(await jobsApi.prefetchSettled(), true);
    assert.equal(searchesOf(m, 'tt900001:1:3'), 1);
    // The last episode of season 1 prefetches episode 1 of season 2.
    await jobsApi.ensure(ep('tt0900001', 1, 3), 'Mock.Show.S01E03.1080p.WEB-GRP.mkv', quietLog);
    assert.equal(await jobsApi.prefetchSettled(), true);
    assert.equal((await jobsApi.status(jobsApi.jobKey(ep('tt0900001', 2, 1), 'Mock.Show.S02E01.1080p.WEB-GRP.mkv'))).state, 'ready');
  } finally {
    m.restore();
  }
});

await test('prefetch: with no Chinese it calls no translator and saves nothing, not even a failure', async () => {
  const m = await prefetchMock();
  m.noChinese.add('tt900002:1:2');
  const lines = [];
  try {
    const r = await jobsApi.ensure(ep('tt0900002', 1, 1), null, (l) => lines.push(l));
    assert.equal(r.ok, true);
    assert.equal(await jobsApi.prefetchSettled(), false, 'nothing saved');
    assert.ok(searchesOf(m, 'tt900002:1:2') >= 1, 'the next episode was searched');
    assert.deepEqual(m.translatorCalls, [], 'no translator called');
    assert.equal((await jobsApi.status(jobsApi.jobKey(ep('tt0900002', 1, 2), null))).state, 'none', 'no result and no failure note');
    assert.ok(lines.some((l) => /prefetch/.test(l) && /no Chinese/.test(l)), 'the log says so');
  } finally {
    m.restore();
  }
});

await test('prefetch: a real request is not slowed by a running prefetch', async () => {
  const m = await prefetchMock();
  m.hang.add('tt900003:1:2');
  try {
    await jobsApi.ensure(ep('tt0900003', 1, 1), null, quietLog);
    const pending = jobsApi.prefetchSettled();
    // wait until the prefetch is stuck in its download
    for (let i = 0; i < 100 && !m.letGo.length; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(m.letGo.length, 1, 'the prefetch is running');
    // As many real searches as there are job slots, all finish meanwhile.
    const started = Date.now();
    const real = await Promise.race([
      Promise.all([jobsApi.ensure(ep('tt0900004', 1, 1), null, quietLog), jobsApi.ensure(ep('tt0900005', 1, 1), null, quietLog)]),
      new Promise((r) => setTimeout(() => r(null), 5000)),
    ]);
    assert.ok(real, `real requests still waiting after ${Date.now() - started} ms`);
    assert.ok(real.every((x) => x.ok));
    assert.equal(m.letGo.length, 1, 'still the one prefetch: one at a time, the others were dropped');
    m.letGo.splice(0).forEach((r) => r());
    await pending;
    await jobsApi.prefetchSettled();
  } finally {
    m.restore();
  }
});

await test('prefetch: PREFETCH_NEXT_EPISODE=false turns it off', async () => {
  const m = await prefetchMock();
  const { config } = await import('../src/config.js');
  try {
    config.prefetchNextEpisode = false;
    await jobsApi.ensure(ep('tt0900006', 1, 1), null, quietLog);
    assert.equal(await jobsApi.prefetchSettled(), null, 'none started');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(searchesOf(m, 'tt900006:1:2'), 0);
    for (const [v, want] of [['false', false], ['0', false], ['off', false], ['', true], [undefined, true], ['true', true]]) {
      if (v === undefined) delete process.env.PREFETCH_NEXT_EPISODE; else process.env.PREFETCH_NEXT_EPISODE = v;
      const { config: c } = await import(`../src/config.js?prefetch=${Math.random()}`);
      assert.equal(c.prefetchNextEpisode, want, `PREFETCH_NEXT_EPISODE=${v}`);
    }
  } finally {
    process.env.PREFETCH_NEXT_EPISODE = 'false';
    m.restore();
  }
});

await test('Nuvio phones (Nuvio/, okhttp/) wait for a slow search; other players get the short wait', async () => {
  const { config } = await import('../src/config.js');
  const { toSrt } = await import('../src/subtitle.js');
  const { app } = await import('../bin/server.js');
  const realFetch = globalThis.fetch;
  // A search that finds one bilingual file on OpenSubtitles after SEARCH_MS:
  // longer than ANSWER_WAIT_MS (200), shorter than ANSWER_WAIT_MOBILE_MS (5000).
  const SEARCH_MS = 1000;
  const zh = ['你好，我们走吧。', '这个地方真的很安静。', '他说他会回来的。'];
  const en = ['Hello, let us go.', 'This place is really quiet.', 'He said he would come back.'];
  const srt = toSrt(Array.from({ length: 300 }, (_, i) => ({ start: 5000 + i * 4000, end: 6500 + i * 4000, text: `${zh[i % 3]}\n${en[i % 3]}` })));
  const json = (o) => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json' } });
  config.opensubtitles.apiKey = 'test';
  let fileId = 100;
  globalThis.fetch = async (url, opts) => {
    const u = new URL(url);
    if (u.hostname === '127.0.0.1') return realFetch(url, opts);
    if (u.host === 'v3-cinemeta.strem.io') return json({ meta: { name: 'Slow Film', releaseInfo: '1999', country: 'United States' } });
    if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/subtitles')) {
      if (u.searchParams.get('languages') === 'en') return json({ data: [] });
      // a new file per search, so no download is shared between titles
      fileId++;
      return json({ data: [{ attributes: { subtitle_id: String(fileId), language: 'zh-cn', download_count: 10, release: 'Slow.Film.1999', files: [{ file_id: fileId, file_name: 'slow.zh' }] } }] });
    }
    if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/download')) return json({ link: `https://dl.example/${JSON.parse(opts.body).file_id}` });
    if (u.host === 'dl.example') {
      await new Promise((r) => setTimeout(r, SEARCH_MS));
      return new Response(srt);
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const list = async (id, ua) => {
    const started = Date.now();
    const r = await fetch(`${base}/subtitles/movie/${id}.json`, { headers: { 'user-agent': ua } });
    return { ms: Date.now() - started, cache: r.headers.get('cache-control'), body: await r.json() };
  };
  try {
    const desktop = await list('tt0000881', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    assert.ok(desktop.ms < SEARCH_MS, `desktop answered after ${desktop.ms} ms`);
    assert.equal(desktop.body.subtitles.length, 2, 'desktop: pending list with the alternative-timing entry');
    assert.equal(desktop.cache, 'no-store');

    for (const [id, ua] of [['tt0000882', 'okhttp/4.12.0'], ['tt0000883', 'Nuvio/1.1.1']]) {
      const phone = await list(id, ua);
      assert.ok(phone.ms >= SEARCH_MS - 50, `${ua} answered after ${phone.ms} ms, before the search finished`);
      assert.equal(phone.body.subtitles.length, 1, `${ua}: the finished list, no pending alternative-timing entry`);
      assert.equal(phone.cache, `max-age=${6 * 3600}, public`, `${ua}: a finished list may be kept`);
    }

    // The desktop's search finishes in the background (and must, before fetch is restored).
    const after = await list('tt0000881', 'okhttp/5.3.2');
    assert.equal(after.body.subtitles.length, 1);
  } finally {
    srv.close();
    globalThis.fetch = realFetch;
    config.opensubtitles.apiKey = '';
  }
});

await test('a search still running at answer time is listed anyway, with a second entry, and must not be kept', async () => {
  const { config } = await import('../src/config.js');
  const realFetch = globalThis.fetch;
  config.opensubtitles.apiKey = 'test';
  // every request hangs, so the search cannot finish within ANSWER_WAIT_MS
  globalThis.fetch = () => new Promise(() => {});
  try {
    const started = Date.now();
    const res = await ask('movie', 'tt0000777');
    assert.ok(Date.now() - started < 2000, `answered after ${Date.now() - started} ms`);
    assert.equal(res.subtitles.length, 2, 'main entry and the alternative-timing entry');
    assert.ok(res.subtitles[0].url.endsWith(`/${SUB_FILE_NAME}`));
    assert.ok(res.subtitles[1].url.endsWith(`/${ALT_FILE_NAME}`));
    assert.equal(res.noStore, true, 'not kept, so the next request sees the finished list');
    assert.equal(res.cacheMaxAge, undefined);
  } finally {
    globalThis.fetch = realFetch;
    config.opensubtitles.apiKey = '';
  }
});

await test('a video hash in the extras reaches the OpenSubtitles search; one arriving on a later request starts no second search', async () => {
  const { config } = await import('../src/config.js');
  const { toSrt } = await import('../src/subtitle.js');
  const realFetch = globalThis.fetch;
  const zh = ['你好，我们走吧。', '这个地方真的很安静。', '他说他会回来的。'];
  const en = ['Hello, let us go.', 'This place is really quiet.', 'He said he would come back.'];
  const srt = toSrt(Array.from({ length: 300 }, (_, i) => ({ start: 5000 + i * 4000, end: 6500 + i * 4000, text: `${zh[i % 3]}\n${en[i % 3]}` })));
  const json = (o) => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json' } });
  const searches = []; // [imdb_id, moviehash] per OpenSubtitles search
  let gate = null; // while set, downloads wait for it
  let fileId = 500;
  config.opensubtitles.apiKey = 'test';
  globalThis.fetch = async (url, opts) => {
    const u = new URL(url);
    if (u.host === 'v3-cinemeta.strem.io') return json({ meta: { name: 'Hash Film', releaseInfo: '2001', country: 'United States' } });
    if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/subtitles')) {
      searches.push([u.searchParams.get('imdb_id'), u.searchParams.get('moviehash')]);
      if (u.searchParams.get('languages') === 'en') return json({ data: [] });
      fileId++;
      return json({ data: [{ attributes: { subtitle_id: String(fileId), language: 'zh-cn', download_count: 10, moviehash_match: Boolean(u.searchParams.get('moviehash')), release: 'Hash.Film.2001', files: [{ file_id: fileId, file_name: 'hash.zh' }] } }] });
    }
    if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/download')) return json({ link: `https://dl.example/${JSON.parse(opts.body).file_id}` });
    if (u.host === 'dl.example') {
      if (gate) await gate;
      return new Response(srt);
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  const logs = [];
  const hashAddon = buildAddon((l) => logs.push(l));
  const askH = (id, extra) => requestContext.run({ baseUrl: 'https://subs.example.test/tok', userAgent: 'Nuvio/1.1.1' }, () => hashAddon.get('subtitles', 'movie', id, extra));
  try {
    // Percent-decoded by the router already; upper case and size as text, as sent.
    let res = await askH('tt0000991', { videoHash: '8E245D9679D31E12', videoSize: '1234567' });
    assert.equal(res.subtitles.length, 1, 'the finished list');
    assert.deepEqual(searches.map(String).sort(), ['991,', '991,', '991,8e245d9679d31e12'], 'the two normal searches as before, plus one with the hash as moviehash');
    assert.ok(logs.some((l) => /hash match: opensubtitles:\d+/.test(l)), `hash match logged:\n${logs.join('\n')}`);

    // Without a hash (or with a malformed one), the search is as before.
    searches.length = 0;
    res = await askH('tt0000992', { videoHash: 'not-a-hash' });
    assert.deepEqual(searches.map(String), ['992,', '992,'], 'no moviehash without a valid hash');

    // First request without a hash; while its search runs, a second one brings the hash.
    searches.length = 0;
    let open;
    gate = new Promise((r) => { open = r; });
    const first = askH('tt0000993', {});
    while (searches.length < 2) await new Promise((r) => setTimeout(r, 10));
    const second = askH('tt0000993', { videoHash: '8e245d9679d31e12', videoSize: '99' });
    await new Promise((r) => setTimeout(r, 100));
    open();
    gate = null;
    await Promise.all([first, second]);
    // And once more after the result exists.
    res = await askH('tt0000993', { videoHash: '8e245d9679d31e12' });
    assert.equal(res.subtitles.length, 1);
    assert.deepEqual(searches.map(String), ['993,', '993,'], 'one search only, without the late hash');
    assert.ok(logs.some((l) => /video hash 8e245d9679d31e12 arrived after the search started \(running\)/.test(l)), 'the late hash is logged while running');
    assert.ok(logs.some((l) => /video hash 8e245d9679d31e12 arrived after the search started \(ready\)/.test(l)), 'and once the result exists');
  } finally {
    gate = null;
    globalThis.fetch = realFetch;
    config.opensubtitles.apiKey = '';
  }
});

await test('over HTTP: manifest, cache header, CORS and file names with "&" in them', async () => {
  const express = (await import('express')).default;
  const { addonRouter } = await import('../src/router.js');
  const app = express();
  app.use((req, res, next) => requestContext.run({ baseUrl: 'https://subs.example.test/tok' }, next));
  app.use(addonRouter(addon));
  app.use((req, res) => res.status(404).end());
  const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const m = await fetch(`${base}/manifest.json`);
    assert.equal(m.headers.get('access-control-allow-origin'), '*');
    assert.equal((await m.json()).id, manifest.id);
    const name = 'House S01E06 & co+1.mkv';
    save('tt0412142:1:6', name);
    const r = await fetch(`${base}/subtitles/series/tt0412142:1:6/filename=${encodeURIComponent(name)}&videoSize=9.json`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), `max-age=${6 * 3600}, public`);
    const body = await r.json();
    assert.ok(body.subtitles[0].url.includes(`/${Buffer.from(name).toString('base64url')}/`), 'the whole file name reached the handler');
    assert.equal((await fetch(`${base}/subtitles/series/tt0412142%3A1%3A6.json`)).status, 200, 'an encoded id');
    assert.equal((await fetch(`${base}/stream/movie/tt0111161.json`)).status, 404, 'no other resources');
    assert.equal((await fetch(`${base}/subtitles/movie/%E0%A4%A.json`)).status, 400, 'a broken %-sequence');
    // tt0000777's search hangs (previous test), so its list is answered as pending
    const p = await fetch(`${base}/subtitles/movie/tt0000777.json`);
    assert.equal(p.headers.get('cache-control'), 'no-store', 'a pending list');
    assert.equal((await p.json()).noStore, undefined, 'noStore is not sent to the player');
  } finally {
    srv.close();
  }
});

await test('the subtitle file: a finished one may be kept an hour, a placeholder not at all', async () => {
  const { config } = await import('../src/config.js');
  config.subWaitMs = 200;
  const { app } = await import('../bin/server.js');
  const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    save('tt0111161', null);
    const done = await fetch(`${base}/sub/tt0111161/_/${SUB_FILE_NAME}`);
    assert.equal(done.status, 200);
    assert.match(await done.text(), /Hi/);
    assert.equal(done.headers.get('cache-control'), 'max-age=3600');
    // tt0000777's search still hangs: the "being prepared" placeholder
    const pending = await fetch(`${base}/sub/tt0000777/_/${SUB_FILE_NAME}`);
    assert.equal(pending.status, 200);
    assert.match(await pending.text(), /being prepared/);
    assert.equal(pending.headers.get('cache-control'), 'no-store');
  } finally {
    srv.close();
  }
});

await test('check-deploy: passes against a good server, names the failing check, never prints the token', async () => {
  const { config, VERSION, ROOT } = await import('../src/config.js');
  const { checkDeploy } = await import('../bin/check-deploy.js');
  const { toSrt } = await import('../src/subtitle.js');
  const { app } = await import('../bin/server.js');
  const express = (await import('express')).default;
  const { promisify } = await import('node:util');
  const { execFile } = await import('node:child_process');
  config.subWaitMs = 200;
  // A finished bilingual file for the checker's title.
  const id = 'tt1375666';
  save(id, null);
  const key = jobKey(parseVideoId(id), null);
  // It opens with Chinese-only credits, as the real Inception file does.
  const credits = ['时代华纳电影公司', '盗梦空间', '感谢提供国语音轨', '字幕：某人', '片头', '片头二']
    .map((text, i) => ({ start: i * 100, end: i * 100 + 50, text }));
  writeFileSync(path.join(process.env.RESULTS_DIR, `${key}.srt`), toSrt([
    ...credits,
    { start: 1000, end: 2000, text: '你好，我们走吧。\nHello, let us go.' },
    { start: 3000, end: 4000, text: '他说他会回来的。\nHe said he would come back.' },
  ]));
  const listen = (a) => new Promise((r) => { const s = a.listen(0, '127.0.0.1', () => r(s)); });
  // The real server, and one whose list answers with the wrong cache header.
  const bad = express();
  bad.use((req, res, next) => {
    if (req.path.startsWith('/subtitles/')) {
      const set = res.setHeader.bind(res);
      res.setHeader = (k, v) => set(k, k.toLowerCase() === 'cache-control' ? 'max-age=60' : v);
    }
    next();
  });
  bad.use(app);
  // The real app behind a token, to see that the token is never printed.
  const tokened = express();
  tokened.use('/sekrit-token-123', app);
  const servers = await Promise.all([app, bad, tokened].map(listen));
  const [good, wrongCache, withToken] = servers.map((s) => `http://127.0.0.1:${s.address().port}`);
  const run = async (opts) => {
    const lines = [];
    const failed = await checkDeploy({ token: config.addonToken, lang: 'chi-test', version: VERSION, zhsubUrl: good, id, print: (l) => lines.push(l), ...opts });
    return { failed, out: lines.join('\n') };
  };
  try {
    let r = await run({ base: good });
    assert.deepEqual(r.failed, [], r.out);
    assert.match(r.out, /ok {3}file/, 'the finished file was checked');
    assert.match(r.out, /ok {3}source zhsubtitle/);

    r = await run({ base: good, version: '0.0.0' });
    assert.deepEqual(r.failed, ['version'], r.out);
    assert.match(r.out, /FAIL version/);

    r = await run({ base: good, lang: 'eng' });
    assert.deepEqual(r.failed, ['list'], r.out);
    assert.match(r.out, /FAIL list/);

    r = await run({ base: wrongCache });
    assert.deepEqual(r.failed, ['list'], r.out);
    assert.match(r.out, /cache max-age=60/);

    r = await run({ base: withToken, token: 'sekrit-token-123' });
    assert.match(r.out, /ok {3}version/, 'the manifest was reached through the token');
    assert.ok(!r.out.includes('sekrit-token-123'), r.out);

    // Run as a command: exit 0 on a good server, 1 on a failing one.
    const env = { ...process.env, PORT: new URL(good).port, ADDON_TOKEN: config.addonToken, SUBTITLE_LANG: 'chi-test', ZHSUB_URL: '' };
    const cmd = (port) => promisify(execFile)(process.execPath, ['bin/check-deploy.js', id], { cwd: ROOT, env: { ...env, PORT: port } })
      .then(() => 0, (e) => e.code);
    assert.equal(await cmd(new URL(good).port), 0);
    assert.equal(await cmd(new URL(wrongCache).port), 1);
  } finally {
    for (const s of servers) s.close();
  }
});

// Per-app counts of list answers (src/stats.js). Earlier tests counted too, so
// these compare before and after.
await test('Nuvio\'s new user agent NuvioMobile/ (Android and iOS) gets the phone wait and counts as a Nuvio phone', async () => {
  const { config } = await import('../src/config.js');
  const { answerWaitFor } = await import('../src/addon.js');
  const { appOf } = await import('../src/stats.js');
  for (const ua of ['NuvioMobile/1.1.0', 'NuvioMobile/dev', 'Nuvio/1.1.1', 'okhttp/4.12.0']) {
    assert.equal(answerWaitFor(ua), config.answerWaitMobileMs, ua);
    assert.equal(appOf(ua), 'nuvio-android', ua);
  }
  for (const ua of ['Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'ktor-client', 'NuvioMobileX/1', 'curl/8.0', '']) {
    assert.equal(answerWaitFor(ua), config.answerWaitMs, ua);
  }
});

const STREMIO_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) StremioShell/4.4.168 Chrome/120.0 Safari/537.36';
const askAs = (userAgent, type, id) =>
  requestContext.run({ baseUrl: 'https://subs.example.test/tok', userAgent }, () => addon.get('subtitles', type, id, {}));

await test('each list answer is counted under its app (by user agent) and its outcome', async () => {
  const { currentStats, flushStats, appOf } = await import('../src/stats.js');
  assert.equal(appOf('Nuvio/1.1.1'), 'nuvio-android');
  assert.equal(appOf('okhttp/5.3.2'), 'nuvio-android');
  assert.equal(appOf('ktor-client'), 'nuvio-ios-or-old');
  assert.equal(appOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'desktop');
  assert.equal(appOf(STREMIO_UA), 'stremio', 'Stremio before the Windows check');
  assert.equal(appOf('curl/8.0'), 'other');
  assert.equal(appOf(''), 'other');

  save('tt0111161', null);
  save('tt0000001', null, { fail: 6 * 3600 * 1000 });
  const before = (await currentStats()).counts;
  // tt0111161 is saved (ready), tt0000001 a remembered failure (empty),
  // tt0000777's search still hangs from an earlier test (pending).
  await askAs('okhttp/4.12.0', 'movie', 'tt0111161');
  await askAs('Nuvio/1.1.1', 'movie', 'tt0000777');
  await askAs('ktor-client', 'movie', 'tt0000001');
  await askAs('ktor-client', 'movie', 'tt0000001');
  await askAs('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'movie', 'tt0111161');
  await askAs(STREMIO_UA, 'movie', 'tt0000777');
  await askAs('curl/8.0', 'movie', 'tt0000001');
  // answers that are not a list for the title are not counted
  await askAs('okhttp/4.12.0', 'movie', 'tt-nope');
  await askAs('okhttp/4.12.0', 'series', 'tt0111161');
  await flushStats();
  const after = (await currentStats()).counts;
  const delta = Object.fromEntries(Object.keys(after).map((a) => [a, Object.fromEntries(Object.keys(after[a]).map((o) => [o, after[a][o] - before[a][o]]))]));
  assert.deepEqual(delta, {
    'nuvio-android': { ready: 1, pending: 1, empty: 0 },
    'nuvio-ios-or-old': { ready: 0, pending: 0, empty: 2 },
    desktop: { ready: 1, pending: 0, empty: 0 },
    stremio: { ready: 0, pending: 1, empty: 0 },
    other: { ready: 0, pending: 0, empty: 1 },
  });
});

await test('the counts survive a restart (logs/stats.json)', async () => {
  const { currentStats, flushStats } = await import('../src/stats.js');
  await flushStats();
  const now = await currentStats();
  assert.ok(now.counts['nuvio-ios-or-old'].empty >= 2);
  // a fresh copy of the module, as after a restart, reads the file
  const restarted = await import(`../src/stats.js?restart=${Math.random()}`);
  assert.deepEqual(await restarted.currentStats(), now);
});

await test('once a day the housekeeping pass logs one line per app with the counts, then starts a new day', async () => {
  const { currentStats, flushStats } = await import('../src/stats.js');
  const { housekeeping } = await import('../src/housekeeping.js');
  const lines = [];
  const log = (l) => {
    if (!l.startsWith('stats month ')) lines.push(l);
  };
  await housekeeping(log);
  assert.deepEqual(lines.filter((l) => l.startsWith('stats')), [], 'not before the day is over');

  const day = await currentStats();
  const expected = Object.entries(day.counts).map(([a, c]) => `stats 24h ${a}: ${c.ready} ready, ${c.pending} pending, ${c.empty} empty`);
  assert.equal(expected[0], `stats 24h nuvio-android: ${day.counts['nuvio-android'].ready} ready, ${day.counts['nuvio-android'].pending} pending, 0 empty`);
  assert.ok(expected.includes(`stats 24h other: ${day.counts.other.ready} ready, ${day.counts.other.pending} pending, ${day.counts.other.empty} empty`));
  assert.equal(expected.length, 5);
  const realNow = Date.now;
  Date.now = () => realNow() + 24 * 3600 * 1000 + 1000;
  try {
    await housekeeping(log);
  } finally {
    Date.now = realNow;
  }
  assert.deepEqual(lines.filter((l) => l.startsWith('stats')), expected);
  await flushStats();
  const next = await currentStats();
  assert.ok(next.since > day.since, 'a new day started');
  for (const c of Object.values(next.counts)) assert.deepEqual(c, { ready: 0, pending: 0, empty: 0 });
  const restarted = await import(`../src/stats.js?again=${Math.random()}`);
  assert.deepEqual(await restarted.currentStats(), next, 'the new day is on disk');
});

// Weekly problem report (v0.9-M12).
const report = await import('../src/report.js');
const { readFileSync, rmSync, existsSync } = await import('node:fs');
const DAY = 24 * 3600 * 1000;
const srtOf = (texts) => texts.map((t, i) => `${i + 1}\n00:00:${String(i).padStart(2, '0')},000 --> 00:00:${String(i).padStart(2, '0')},900\n${t}\n`).join('\n');
const clean = (n = 200) => srtOf(Array.from({ length: n }, (_, i) => `中文${i}\nEnglish ${i}`));

await test('a finished job (the mocked search above) leaves one record', async () => {
  const recs = await report.readRecords();
  assert.ok(recs.length >= 1, 'a record was written');
  for (const r of recs) {
    assert.ok(Number.isFinite(r.at) && r.id && r.outcome, JSON.stringify(r));
    assert.ok(Array.isArray(r.warnings));
  }
});

await test('a translated result with a run of empty Chinese cues is flagged; a full one is not', () => {
  const video = { imdbId: 'tt0251497', season: 3, episode: 4 };
  const texts = Array.from({ length: 300 }, (_, i) => (i === 120 || i === 121 ? `English ${i}` : `中文${i}\nEnglish ${i}`));
  const mt = (srt) => ({ srt, mode: 'translated', altShiftMs: null, chosen: { id: '123 (deepl)', ai: 'machine-translated by deepl' }, reference: { id: 'opensubtitles:123', release: { score: 0.5 } } });
  const bad = report.jobRecord(video, 'Hells.Kitchen.S03E04.mkv', { result: mt(srtOf(texts)) });
  assert.equal(bad.outcome, 'translated');
  assert.equal(bad.engine, 'deepl');
  assert.equal(bad.en, 'opensubtitles:123');
  assert.deepEqual(bad.warnings, ['2 of 300 cues without Chinese (longest run 2)']);
  const good = report.jobRecord(video, 'Hells.Kitchen.S03E04.mkv', { result: mt(clean(300)) });
  assert.deepEqual(good.warnings, []);
  // A single empty cue in 300 is under 1% and no run: not flagged.
  const one = texts.map((t, i) => (i === 121 ? `中文${i}\nEnglish ${i}` : t));
  assert.deepEqual(report.jobRecord(video, 'x.mkv', { result: mt(srtOf(one)) }).warnings, []);
});

await test('the other warning signs and failed outcomes are recorded', () => {
  const video = { imdbId: 'tt0983514', season: 9, episode: 1 };
  const merged = report.jobRecord(video, 'KN.S09E01.mkv', { result: { srt: clean(), mode: 'merged', altShiftMs: 1000, chosen: { id: 'assrt:9' }, reference: { id: 'opensubtitles:5', release: { score: 0 } } } });
  assert.equal(merged.zh, 'assrt:9');
  assert.deepEqual(merged.warnings, ['alt timing used (1.0s)', 'English reference has no release match']);
  const noSubs = Object.assign(new Error('no usable Chinese or bilingual subtitles found'), { code: 'NO_SUBTITLES', transient: false });
  assert.equal(report.jobRecord(video, null, { error: noSubs }).outcome, 'nothing');
  const seen = {};
  report.watchLine(seen, 'Episode: Kitchen Nightmares (2007)  tt0983514:9:1  [US]');
  report.watchLine(seen, 'episode title "freddys steak house" not found in season 9');
  const r = report.jobRecord(video, 'KN.S09E01.mkv', { error: noSubs, seen });
  assert.equal(r.outcome, 'title-mismatch');
  assert.equal(r.title, 'Kitchen Nightmares');
  assert.equal(report.jobRecord(video, null, { error: new Error('quota used up') }).outcome, 'failed: quota used up');
});

await test('a week of records gives a report listing only the problem titles, with their reasons', () => {
  const now = Date.UTC(2026, 11, 18, 12);
  const at = (days) => now - days * DAY;
  const rec = (o) => ({ zh: null, en: null, engine: null, warnings: [], season: null, episode: null, file: null, title: null, ...o });
  const records = [
    rec({ at: at(1), id: 'tt0111161', imdbId: 'tt0111161', title: 'The Shawshank Redemption', outcome: 'merged', zh: 'a', en: 'b' }),
    rec({ at: at(2), id: 'tt0412142:1:6', imdbId: 'tt0412142', title: 'House', outcome: 'bilingual' }),
    rec({ at: at(2), id: 'tt0388629:1:1', imdbId: 'tt0388629', title: 'One Piece', outcome: 'nothing' }),
    rec({ at: at(3), id: 'tt0983514:9:1', imdbId: 'tt0983514', title: 'Kitchen Nightmares', file: 'KN.S09E01.mkv', outcome: 'title-mismatch' }),
    rec({ at: at(3), id: 'tt0251497:3:4', imdbId: 'tt0251497', title: "Hell's Kitchen", outcome: 'translated', engine: 'deepl', warnings: ['2 of 300 cues without Chinese (longest run 2)'] }),
    rec({ at: at(4), id: 'tt0251497:3:5', imdbId: 'tt0251497', title: "Hell's Kitchen", outcome: 'merged', warnings: ['alt timing used (1.0s)'] }),
    rec({ at: at(5), id: 'tt9999999', imdbId: 'tt9999999', outcome: 'failed: quota used up' }),
    // rebuilt later in the week and clean now: the latest record counts
    rec({ at: at(6), id: 'tt0903747:1:1', imdbId: 'tt0903747', title: 'Breaking Bad', outcome: 'nothing' }),
    rec({ at: at(1), id: 'tt0903747:1:1', imdbId: 'tt0903747', title: 'Breaking Bad', outcome: 'merged' }),
    // older than the week: left out
    rec({ at: at(9), id: 'tt0000001', imdbId: 'tt0000001', title: 'Old', outcome: 'nothing' }),
  ];
  const rep = report.buildReport(records, { from: now - 7 * DAY, to: now + 1 });
  assert.deepEqual(rep.problems.map((p) => p.show), ["Hell's Kitchen (tt0251497)", 'Kitchen Nightmares (tt0983514)', 'One Piece (tt0388629)', 'tt9999999']);
  assert.deepEqual(rep.problems[0].items.map((i) => [i.id, i.reasons]), [
    ['tt0251497:3:4', ['translated', '2 of 300 cues without Chinese (longest run 2)']],
    ['tt0251497:3:5', ['alt timing used (1.0s)']],
  ]);
  assert.deepEqual(rep.counts, { merged: 3, bilingual: 1, translated: 1, 'chinese-only': 0, nothing: 1, 'title-mismatch': 1, failed: 1 });
  const text = report.formatReport(rep);
  assert.match(text, /- tt0983514:9:1 KN\.S09E01\.mkv: title-mismatch/);
  assert.match(text, /- tt0388629:1:1: nothing/);
  assert.match(text, /- tt9999999: failed: quota used up/);
  assert.doesNotMatch(text, /Shawshank|House|Breaking Bad|Old/);
  assert.match(text, /## Summary\n- merged: 3\n- bilingual: 1\n- translated: 1/);
});

await test('job records older than 8 weeks are dropped', async () => {
  const now = Date.now();
  const video = { imdbId: 'tt0111161' };
  const result = { srt: clean(), mode: 'merged', altShiftMs: null, chosen: { id: 'a' }, reference: null };
  rmSync(path.join(process.env.LOGS_DIR, 'jobs.jsonl'), { force: true });
  await report.recordJob(video, 'old.mkv', { result }, now - 8 * 7 * DAY - 1000);
  await report.recordJob(video, 'kept.mkv', { result }, now - 8 * 7 * DAY + 60000);
  await report.recordJob(video, 'new.mkv', { result }, now);
  assert.equal(await report.pruneRecords(now), 1);
  assert.deepEqual((await report.readRecords()).map((r) => r.file), ['kept.mkv', 'new.mkv']);
  assert.equal(await report.pruneRecords(now), 0);
});

await test('the weekly report is written once per 7 days, with one log line', async () => {
  const logs = process.env.LOGS_DIR;
  for (const n of ['report-state.json', 'jobs.jsonl']) rmSync(path.join(logs, n), { force: true });
  const start = Date.UTC(2026, 11, 1, 12);
  await report.recordJob({ imdbId: 'tt0388629', season: 1, episode: 1 }, null,
    { error: Object.assign(new Error('none'), { code: 'NO_SUBTITLES' }), seen: { title: 'One Piece' } }, start + DAY);
  const lines = [];
  const log = (l) => lines.push(l);
  assert.equal(await report.reportTick(log, start), null, 'the first tick starts the week');
  assert.equal(await report.reportTick(log, start + 6 * DAY), null);
  const file = await report.reportTick(log, start + 7 * DAY);
  const name = `report-${new Date(start + 7 * DAY).toLocaleString('sv-SE').slice(0, 10)}`;
  assert.equal(file, path.join(logs, `${name}.md`));
  assert.match(readFileSync(file, 'utf8'), /## One Piece \(tt0388629\)\n- tt0388629 S01E01: nothing/);
  assert.ok(existsSync(path.join(logs, `${name}.json`)));
  assert.equal(await report.reportTick(log, start + 7 * DAY + 3600000), null, 'not again the same week');
  assert.equal(await report.reportTick(log, start + 13 * DAY), null);
  assert.ok(await report.reportTick(log, start + 14 * DAY));
  const weekly = lines.filter((l) => l.startsWith('report:'));
  assert.equal(weekly.length, 2);
  assert.equal(weekly[0], `report: weekly problem report written to logs/${name}.md (1 problem title(s) of 1)`);
});

await test('the report route answers with the token and refuses without it', async () => {
  const { config } = await import('../src/config.js');
  const realToken = config.addonToken;
  config.addonToken = 'sekrit-tok';
  let app;
  try {
    ({ app } = await import(`../bin/server.js?token=${Math.random()}`));
  } finally {
    config.addonToken = realToken;
  }
  // The latest report written by the previous test; make it mention the token
  // to check it is never sent.
  const logs = process.env.LOGS_DIR;
  const { readdirSync } = await import('node:fs');
  const md = readdirSync(logs).filter((n) => /^report-.*\.md$/.test(n)).sort().pop();
  writeFileSync(path.join(logs, md), `${readFileSync(path.join(logs, md), 'utf8')}\nsekrit-tok\n`);
  const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const r = await fetch(`${base}/sekrit-tok/report`);
    assert.equal(r.status, 200);
    const text = await r.text();
    assert.match(text, /# Problem report/);
    assert.match(text, /## Summary/);
    assert.doesNotMatch(text, /sekrit-tok/);
    const j = await fetch(`${base}/sekrit-tok/report.json`);
    assert.equal(j.status, 200);
    assert.ok(Array.isArray((await j.json()).problems));
    assert.equal((await fetch(`${base}/report`)).status, 404, 'no token');
    assert.equal((await fetch(`${base}/report.json`)).status, 404, 'no token');
    assert.equal((await fetch(`${base}/wrong-tok/report`)).status, 404, 'wrong token');
  } finally {
    srv.close();
  }
});

await test('over the monthly translation limit, one entry says so in its label', async () => {
  save('tt0000013', null, { fail: 3600000, error: 'no usable Chinese or bilingual subtitles found; monthly translation limit reached' });
  const res = await ask('movie', 'tt0000013');
  assert.equal(res.subtitles.length, 1);
  assert.equal(res.subtitles[0].label, 'Chinese-English: monthly translation limit reached');
  assert.equal(res.subtitles[0].lang, 'chi-test');
  // Any other failure still lists nothing.
  save('tt0000014', null, { fail: 3600000, error: 'no usable Chinese or bilingual subtitles found' });
  assert.deepEqual((await ask('movie', 'tt0000014')).subtitles, []);
});

const { config: spendConfig } = await import('../src/config.js');
const { currentStats, statsTick } = await import('../src/stats.js');
const monthDate = new Date();
const spendMonth = `${monthDate.getFullYear()}-${String(monthDate.getMonth() + 1).padStart(2, '0')}`;
const sampleSpend = { month: spendMonth, usd: 0.123, translations: 3 };

async function withSpendFile(limitUsd, contents, fn) {
  const { logsDir } = spendConfig;
  const oldLimit = spendConfig.translate.monthlyLimitUsd;
  const dir = mkdtempSync(path.join(DATA, 'spend-'));
  const file = path.join(dir, 'spend.json');
  if (contents === 'directory') mkdirSync(file);
  else if (contents !== undefined) writeFileSync(file, contents);
  spendConfig.logsDir = dir;
  spendConfig.translate.monthlyLimitUsd = limitUsd;
  try {
    await fn(dir);
  } finally {
    spendConfig.logsDir = logsDir;
    spendConfig.translate.monthlyLimitUsd = oldLimit;
  }
}

async function dailySpendLines() {
  const lines = [];
  await statsTick((line) => lines.push(line), (await currentStats()).since + DAY);
  return lines;
}

async function writeSpendReport(dir) {
  // The report period is deliberately in a different month from the server clock.
  const start = Date.UTC(2020, 0, 1, 12);
  const lines = [];
  const log = (line) => lines.push(line);
  await report.reportTick(log, start);
  const file = await report.reportTick(log, start + report.WEEK_MS);
  return { lines, md: readFileSync(file, 'utf8'), json: JSON.parse(readFileSync(file.replace(/\.md$/, '.json'), 'utf8')) };
}

for (const [label, limit, spend, expected] of [
  ['limit', 2, sampleSpend, 'US$0.12 of 2.00, 3 translations'],
  ['no limit', null, sampleSpend, 'US$0.12, no limit, 3 translations'],
  ['translation off', 0, sampleSpend, 'translation off'],
  ['older month', 2, { ...sampleSpend, month: '2019-01' }, 'US$0.00 of 2.00, 0 translations'],
  ['missing file', 2, undefined, 'US$0.00 of 2.00, 0 translations'],
  ['genuine zero', 2, { ...sampleSpend, usd: 0, translations: 0 }, 'US$0.00 of 2.00, 0 translations'],
]) {
  await test(`spend daily: ${label}`, () => withSpendFile(limit, JSON.stringify(spend), async () => {
    const lines = await dailySpendLines();
    assert.deepEqual(lines.filter((line) => !line.startsWith('stats 24h ')), [`stats month ${spendMonth} translation: ${expected}`]);
  }));
}

await test('spend weekly: JSON figures', () => withSpendFile(2, JSON.stringify(sampleSpend), async (dir) => {
  const { json } = await writeSpendReport(dir);
  assert.deepEqual(json.spend, { ...sampleSpend, limitUsd: 2 });
}));

await test('spend weekly: Markdown figures', () => withSpendFile(2, JSON.stringify(sampleSpend), async (dir) => {
  const { md } = await writeSpendReport(dir);
  assert.ok(md.split('\n').includes(`Month ${spendMonth} translation: US$0.12 of 2.00, 3 translations`));
}));

for (const [label, contents] of [
  ['unreadable file', 'directory'],
  ['malformed JSON', '{'],
  ['invalid figures', JSON.stringify({ ...sampleSpend, translations: '3' })],
]) {
  await test(`spend daily: ${label}`, () => withSpendFile(2, contents, async () => {
    const lines = await dailySpendLines();
    assert.equal(lines.filter((line) => line.startsWith('stats 24h ')).length, 5);
    const extra = lines.filter((line) => !line.startsWith('stats 24h '));
    assert.equal(extra.length, 1);
    assert.match(extra[0], /^translation spend read failed:/);
  }));

  await test(`spend weekly: ${label}`, () => withSpendFile(2, contents, async (dir) => {
    const { lines, md, json } = await writeSpendReport(dir);
    assert.match(md, /## Summary/);
    assert.doesNotMatch(md, /Month .* translation:/);
    assert.equal(Object.hasOwn(json, 'spend'), false);
    assert.equal(lines.filter((line) => line.startsWith('report: weekly problem report written')).length, 1);
    const extra = lines.filter((line) => !line.startsWith('report: weekly problem report written'));
    assert.equal(extra.length, 1);
    assert.match(extra[0], /^translation spend read failed:/);
  }));
}

// ---- Self-check after a start (src/selfcheck.js) ----
await test('self-check: passes only when the file was checked, retries, and shows names only', async () => {
  const { config } = await import('../src/config.js');
  const { runSelfCheck, selfCheckLine } = await import('../src/selfcheck.js');
  const { app } = await import('../bin/server.js');
  config.commit = 'abc1234';
  const opts = { log: quietLog, attempts: 3, pauseMs: 1, episode: null }; // the episode has its own checks below
  const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const shown = async () => {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}${config.addonToken ? `/${config.addonToken}` : ''}/health/deploy`);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return res.text();
  };
  try {
    assert.equal(await shown(), 'abc1234 off');
    // Fails once, then passes.
    let calls = 0;
    const flaky = async ({ print }) => {
      calls++;
      if (calls === 1) return ['source zhsubtitle'];
      print('ok   file: 200');
      return [];
    };
    const running = runSelfCheck({ ...opts, pauseMs: 100, check: flaky });
    assert.equal(await shown(), 'abc1234 checking');
    assert.equal(await running, 'passed');
    assert.equal(calls, 2);
    assert.equal(await shown(), 'abc1234 passed');
    // Every check fine but the file never looked at: not a pass.
    calls = 0;
    await runSelfCheck({ ...opts, check: async ({ print }) => { calls++; print('skip file: list not finished'); return []; } });
    assert.equal(calls, 3);
    assert.equal(await shown(), 'abc1234 failed: file');
    await runSelfCheck({ ...opts, check: async () => ['version', 'list'] });
    assert.equal(selfCheckLine(), 'abc1234 failed: version, list');
    await runSelfCheck({ ...opts, check: async () => { throw new Error('http://secret.example/token'); } });
    assert.equal(await shown(), 'abc1234 failed: error');
  } finally {
    srv.close();
    config.commit = '';
  }
});

await test('self-check: its title is never machine-translated, other titles still are', async () => {
  const m = await prefetchMock();
  const { config } = await import('../src/config.js');
  config.prefetchNextEpisode = false;
  m.noChinese.add('tt900031:1:1').add('tt900032:1:1');
  jobsApi.neverTranslate.add('tt0900031');
  try {
    const r = await jobsApi.ensure(ep('tt0900031', 1, 1), null, quietLog);
    assert.equal(r.ok, false);
    assert.deepEqual(m.translatorCalls, [], 'no translator called');
    assert.ok(r.retryInMs <= 10 * 60 * 1000, 'tried again soon');
    await jobsApi.ensure(ep('tt0900032', 1, 1), null, quietLog);
    assert.ok(m.translatorCalls.length > 0, 'an ordinary title is still translated');
  } finally {
    jobsApi.neverTranslate.delete('tt0900031');
    m.restore();
  }
});

await test('self-check: tries a TV episode after the film, and fails only for what the add-on itself does wrong', async () => {
  const { config } = await import('../src/config.js');
  const { runSelfCheck, selfCheckLine, CHECK_TITLE, CHECK_EPISODE } = await import('../src/selfcheck.js');
  const { checkDeploy } = await import('../bin/check-deploy.js');
  const { app } = await import('../bin/server.js');
  const express = (await import('express')).default;
  const { rmSync } = await import('node:fs');
  const m = await prefetchMock(); // Cinemeta, OpenSubtitles and a translator that must not be called
  const saved = { port: config.port, subWaitMs: config.subWaitMs, answerWaitMs: config.answerWaitMs, commit: config.commit };
  config.commit = 'abc1234';
  config.subWaitMs = 200;
  // The list waits for the search, so that a busy machine does not turn one try
  // into two; only the hung search below is answered early.
  config.answerWaitMs = 20000;
  // What the wrapper in front of the real app breaks for the episode's list.
  let broken = null;
  const front = express();
  front.use((req, res, next) => {
    if (!req.path.startsWith('/subtitles/series/')) return next();
    if (broken === 'status') return res.status(500).end();
    if (broken === 'list') return res.send('not a list');
    next();
  });
  front.use(app);
  const srv = await new Promise((r) => { const s = front.listen(0, '127.0.0.1', () => r(s)); });
  config.port = srv.address().port;
  const key = jobKey(parseVideoId(CHECK_EPISODE), null);
  const file = (ext) => path.join(process.env.RESULTS_DIR, `${key}${ext}`);
  const clear = () => ['.srt', '.srt.tmp', '.alt.srt', '.meta.json', '.fail.json'].forEach((e) => rmSync(file(e), { recursive: true, force: true }));
  const asked = [];
  const logs = [];
  let film = [];
  const run = async (opts = {}) => {
    asked.length = 0;
    logs.length = 0;
    await runSelfCheck({
      log: (l) => logs.push(l), attempts: 2, pauseMs: 100, episodeAttempts: 4,
      check: async (o) => {
        asked.push(o.id);
        if (o.id !== CHECK_TITLE) return checkDeploy({ ...o, print: (l) => { logs.push(l); o.print(l); } });
        o.print('ok   file: 200');
        return film;
      },
      ...opts,
    });
    return selfCheckLine();
  };
  try {
    assert.equal(CHECK_EPISODE, 'tt0108778:1:1');
    clear();
    config.subWaitMs = 20000; // one try has to do, also on a busy machine
    assert.equal(await run(), 'abc1234 passed', logs.join('\n'));
    config.subWaitMs = 200;
    assert.deepEqual(asked, [CHECK_TITLE, CHECK_EPISODE]);
    assert.ok(logs.some((l) => /^ok +episode-list/.test(l)) && logs.some((l) => /^ok +episode-file/.test(l)), logs.join('\n'));
    // no next episode prepared, neither by the search nor by the saved result
    // (timed, as one would wait here behind the hung searches of earlier tests)
    const underWay = () => Promise.race([jobsApi.prefetchSettled(), new Promise((r) => setTimeout(() => r('under way'), 1000))]);
    assert.equal(await underWay(), null);
    await run();
    assert.equal(await underWay(), null);
    assert.equal(searchesOf(m, 'tt108778:1:2'), 0);

    film = ['list'];
    assert.equal(await run(), 'abc1234 failed: list');
    assert.ok(!asked.includes(CHECK_EPISODE), 'a failed film is enough');
    film = [];

    broken = 'status';
    assert.equal(await run(), 'abc1234 failed: episode-list');
    broken = 'list';
    assert.equal(await run(), 'abc1234 failed: episode-list');
    broken = null;

    // a saved "subtitle" that is none
    writeFileSync(file('.srt'), 'not a subtitle');
    assert.equal(await run(), 'abc1234 failed: episode-file', logs.join('\n'));

    // an exception while building it: the result can't be written
    clear();
    mkdirSync(file('.srt.tmp'));
    assert.equal(await run(), 'abc1234 failed: episode-error', logs.join('\n'));

    // the same kind of note, but left from before this check
    clear();
    writeFileSync(file('.fail.json'), JSON.stringify({ at: Date.now() - 1000, error: 'boom', ttlMs: 600000 }));
    assert.equal(await run(), 'abc1234 passed', logs.join('\n'));
    assert.ok(logs.some((l) => /self-check episode: no file to check/.test(l)), logs.join('\n'));

    // no Chinese anywhere: not translated, not held against the version
    clear();
    m.noChinese.add('tt108778:1:1');
    assert.equal(await run(), 'abc1234 passed', logs.join('\n'));
    assert.ok(logs.some((l) => /self-check episode: nothing found or a source failed/.test(l)), logs.join('\n'));
    assert.deepEqual(m.translatorCalls, []);

    // the source is down
    clear();
    const mocked = globalThis.fetch;
    globalThis.fetch = async (url, o) => (new URL(url).hostname === 'api.opensubtitles.com' ? new Response('down', { status: 500 }) : mocked(url, o));
    try {
      assert.equal(await run(), 'abc1234 passed', logs.join('\n'));
    } finally {
      globalThis.fetch = mocked;
    }

    // still searching when the time is up: one attempt, passed
    clear();
    m.noChinese.delete('tt108778:1:1');
    m.hang.add('tt108778:1:1');
    config.answerWaitMs = saved.answerWaitMs;
    assert.equal(await run({ budgetMs: 0 }), 'abc1234 passed', logs.join('\n'));
    assert.equal(asked.filter((id) => id === CHECK_EPISODE).length, 1);
    m.hang.clear();
    while (m.letGo.length) m.letGo.pop()();
    await jobsApi.ensure(parseVideoId(CHECK_EPISODE), null, quietLog);

    // only that episode is held: the next one is still translated
    m.noChinese.add('tt108778:1:2');
    await jobsApi.ensure(ep('tt0108778', 1, 2), null, quietLog);
    assert.ok(m.translatorCalls.length > 0);
  } finally {
    srv.close();
    clear();
    Object.assign(config, saved);
    m.restore();
  }
});

// ---- Temporary subtitle from another copy (v0.10) ----
const fs = await import('node:fs');
const metaFileOf = (id, filename) => path.join(process.env.RESULTS_DIR, `${jobKey(parseVideoId(id), filename)}.meta.json`);
const srtFileOf = (id, filename) => metaFileOf(id, filename).replace(/meta\.json$/, 'srt');
const saveCopy = (id, filename, text, { at = Date.now(), meta = {} } = {}) => {
  fs.writeFileSync(srtFileOf(id, filename), `1\n00:00:01,000 --> 00:00:02,000\n${text}\n\n2\n00:11:00,000 --> 00:11:02,000\nlast ${text}\n`);
  fs.writeFileSync(metaFileOf(id, filename), JSON.stringify({ at, degraded: false, video: id, filename, ...meta }));
};

await test('a saved result records its video and file name, and a rebuild keeps other meta fields', async () => {
  const m = await prefetchMock();
  const { config } = await import('../src/config.js');
  config.prefetchNextEpisode = false;
  try {
    const video = ep('tt0900050', 1, 1);
    await jobsApi.ensure(video, 'Mock.Show.S01E01.mkv', quietLog);
    const file = metaFileOf('tt0900050:1:1', 'Mock.Show.S01E01.mkv');
    const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(meta.video, 'tt0900050:1:1');
    assert.equal(meta.filename, 'Mock.Show.S01E01.mkv');
    // a rebuild that keeps the saved one, and one that replaces it
    for (const change of [{ mode: 'merged' }, { mode: 'chinese-only' }]) {
      fs.writeFileSync(file, JSON.stringify({ ...meta, ...change, extra: 'kept', at: 0 }));
      await jobsApi.refreshIfStale(video, 'Mock.Show.S01E01.mkv', quietLog);
      const after = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.ok(after.at > 0, 'rewritten');
      assert.deepEqual([after.extra, after.video, after.filename], ['kept', meta.video, meta.filename]);
    }
  } finally {
    m.restore();
  }
});

await test('otherResult: same video, another file name; closest release first, then newest', async () => {
  const id = 'tt0900060';
  const video = parseVideoId(id);
  const mine = 'Film.2001.1080p.BluRay-GRP.mkv';
  assert.equal(await jobsApi.otherResult(video, mine), null);
  saveCopy(id, mine, 'own');
  saveCopy('tt0900061', 'Film.2001.720p.BluRay-GRP.mkv', 'another title');
  assert.equal(await jobsApi.otherResult(video, mine), null, 'its own result and other titles do not count');
  saveCopy(id, 'Film.2001.HDTV-OLD.mkv', 'old', { at: 1000 });
  saveCopy(id, 'Film.2001.HDTV-NEW.mkv', 'new', { at: 2000 });
  assert.match((await jobsApi.otherResult(video, mine)).srt, /new/);
  saveCopy(id, 'Film.2001.720p.BluRay-GRP.mkv', 'close', { at: 1 });
  assert.equal((await jobsApi.otherResult(video, mine)).filename, 'Film.2001.720p.BluRay-GRP.mkv');
  // unreadable meta or subtitle, and an older meta, are skipped
  fs.rmSync(srtFileOf(id, 'Film.2001.720p.BluRay-GRP.mkv'));
  fs.writeFileSync(metaFileOf(id, 'broken.mkv'), '{');
  saveCopy(id, 'Film.2001.1080p.BluRay-OTHER.mkv', 'older meta', { meta: { video: undefined } });
  assert.match((await jobsApi.otherResult(video, mine)).srt, /new/);
});

await test('otherResult: a copy naming another episode is never used', async () => {
  const id = 'tt0900062:9:1';
  const video = parseVideoId(id);
  const mine = 'Mock.Kitchen.S09E01.Freddys.Steak.House.1080p.WEB-DL-GRP.mkv';
  saveCopy(id, 'Mock.Kitchen.S09E01.Road.to.Super.Bowl.1080p.WEB-DL-GRP.mkv', 'other episode');
  assert.equal(await jobsApi.otherResult(video, mine), null);
  saveCopy(id, 'Mock.Kitchen.S09E01.Freddys.Steak.House.720p.HDTV-X.mkv', 'same episode');
  assert.match((await jobsApi.otherResult(video, mine)).srt, /same episode/);
});

await test('while the search runs, the link serves another copy with notes; not found stays not found', async () => {
  const { config } = await import('../src/config.js');
  config.subWaitMs = 200;
  const lines = [];
  const { app } = await import('../bin/server.js');
  const realFetch = globalThis.fetch;
  config.opensubtitles.apiKey = 'test';
  // tt0900072's search finishes at once with nothing; every other one hangs.
  const json = (o) => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json' } });
  let nothing = false;
  globalThis.fetch = (url, opts) => {
    if (new URL(url).hostname === '127.0.0.1') return realFetch(url, opts);
    if (!nothing) return new Promise(() => {});
    return Promise.resolve(json(new URL(url).host === 'v3-cinemeta.strem.io' ? { meta: { name: 'No Film', releaseInfo: '1999' } } : { data: [] }));
  };
  const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const link = (id, name, sub) => fetch(`http://127.0.0.1:${srv.address().port}/sub/${id}/${Buffer.from(name).toString('base64url')}/${sub}`);
  try {
    // first, while a job slot is still free
    nothing = true;
    saveCopy('tt0900072', 'Film.A.mkv', 'copy');
    assert.match(await (await link('tt0900072', 'Film.B.mkv', SUB_FILE_NAME)).text(), /No Chinese subtitles/);
    nothing = false;
    saveCopy('tt0900070', 'Film.A.mkv', 'copy');
    for (const sub of [SUB_FILE_NAME, ALT_FILE_NAME]) {
      const res = await link('tt0900070', 'Film.B.mkv', sub);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      const blocks = (await res.text()).trim().split('\n\n').map((b) => b.split('\n'));
      assert.deepEqual(blocks.map((b) => b[0]), ['1', '2', '3', '4', '5'], 'numbered');
      assert.deepEqual(blocks.map((b) => b[1].slice(0, 8)), ['00:00:00', '00:00:01', '00:05:00', '00:10:00', '00:11:00'], 'sorted');
      assert.equal(blocks[0][1], '00:00:00,000 --> 00:00:06,000');
      assert.deepEqual(blocks[0].slice(2), ['临时字幕，时间可能不准，请稍后重新选择', 'Temporary subtitles from another copy, timing may be off. Select them again in a minute.']);
      assert.equal(blocks[1][2], 'copy');
    }
    assert.match(await (await link('tt0900071', 'Film.B.mkv', SUB_FILE_NAME)).text(), /being prepared/, 'no other copy');
  } finally {
    srv.close();
    globalThis.fetch = realFetch;
    config.opensubtitles.apiKey = '';
  }
});

// ---- Larger Chinese line (v0.10) ----
await test('large Chinese: on by default, the first entry, labelled so; not with the monthly-limit entry', async () => {
  const { config } = await import('../src/config.js');
  for (const [v, want] of [['false', false], ['off', false], [undefined, true], ['', true]]) {
    if (v === undefined) delete process.env.LARGE_CHINESE; else process.env.LARGE_CHINESE = v;
    const { config: c } = await import(`../src/config.js?large=${Math.random()}`);
    assert.equal(c.largeChinese, want, `LARGE_CHINESE=${v}`);
  }
  process.env.LARGE_CHINESE = 'false';
  config.largeChinese = true;
  try {
    save('tt0900080', null, { alt: true });
    const res = await ask('movie', 'tt0900080');
    assert.equal(res.subtitles.length, 3);
    assert.deepEqual(res.subtitles[0], {
      id: 'bilingual-large-tt0900080', url: 'https://subs.example.test/tok/sub/tt0900080/_/Chinese-English.large.zh.ass',
      lang: 'chi-test', label: 'Chinese-English (large Chinese)',
    });
    save('tt0900081', null);
    assert.deepEqual((await ask('movie', 'tt0900081')).subtitles.map((s) => s.id), ['bilingual-large-tt0900081', 'bilingual-tt0900081']);
    assert.equal((await ask('movie', 'tt0000013')).subtitles.length, 1, 'the monthly-limit entry alone');
  } finally {
    config.largeChinese = false;
  }
});

await test('large Chinese: the link returns ASS for finished, temporary and placeholder subtitles, cached like the SRT', async () => {
  const { config } = await import('../src/config.js');
  config.subWaitMs = 200;
  const { app } = await import('../bin/server.js');
  const { checkDeploy } = await import('../bin/check-deploy.js');
  const { VERSION } = await import('../src/config.js');
  const realFetch = globalThis.fetch;
  config.opensubtitles.apiKey = 'test';
  globalThis.fetch = (url, opts) => (new URL(url).hostname === '127.0.0.1' ? realFetch(url, opts) : new Promise(() => {}));
  const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const get = async (p) => {
    const r = await fetch(`${base}/sub/${p}/Chinese-English.large.zh.ass`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'text/x-ssa; charset=utf-8');
    const text = await r.text();
    assert.match(text, /^\[Script Info\]/);
    return [r.headers.get('cache-control'), text];
  };
  try {
    save('tt0900082', null);
    let [cache, text] = await get('tt0900082/_');
    assert.equal(cache, 'max-age=3600');
    assert.match(text, /\{\\fs48\}Hi/);
    saveCopy('tt0900083', 'Film.A.mkv', '你好');
    [cache, text] = await get(`tt0900083/${Buffer.from('Film.B.mkv').toString('base64url')}`);
    assert.equal(cache, 'no-store');
    assert.match(text, /临时字幕/);
    assert.match(text, /\{\\fs77\}你好/);
    [cache, text] = await get('tt0900084/_');
    assert.equal(cache, 'no-store');
    assert.match(text, /中英字幕准备中/);
    // the deploy check still passes with the extra entry in the list
    config.largeChinese = true;
    const lines = [];
    const failed = await checkDeploy({ base, lang: 'chi-test', version: VERSION, zhsubUrl: '', print: (l) => lines.push(l) });
    assert.deepEqual(failed, [], lines.join('\n'));
    assert.match(lines.join('\n'), /ok {3}list: tt1375666 200, 2 entries/);
    assert.match(lines.join('\n'), /ok {3}file/);
  } finally {
    config.largeChinese = false;
    srv.close();
    globalThis.fetch = realFetch;
    config.opensubtitles.apiKey = '';
  }
});

await test('source failures are counted per job, without error texts, and summed in the week report', () => {
  const video = { imdbId: 'tt0111161' };
  const trouble = [
    'subdl search: HTTP 500 https://x.example/?api_key=sekrit',
    'zhsubtitle:12 download: timed out',
    'zhsubtitle search: search timed out after 6s',
    'opensubtitles season search: HTTP 503',
    'translation: subdl search: no',
    'nosuchsite search: x',
  ];
  const result = { srt: clean(), mode: 'merged', altShiftMs: null, chosen: { id: 'a' }, reference: null, trouble };
  const rec = report.jobRecord(video, 'a.mkv', { result });
  assert.deepEqual(rec.sourceFailures, { subdl: 1, zhsubtitle: 2, opensubtitles: 1 });
  assert.doesNotMatch(JSON.stringify(rec), /sekrit|https|HTTP|timed out/);
  assert.equal('sourceFailures' in report.jobRecord(video, 'a.mkv', { result: { ...result, trouble: ['translation: x'] } }), false);
  const error = Object.assign(new Error('none'), { code: 'NO_SUBTITLES', transient: true, trouble: ['zhsubtitle search: x'] });
  assert.deepEqual(report.jobRecord(video, 'a.mkv', { error }).sourceFailures, { zhsubtitle: 1 });

  const now = Date.now();
  const old = { at: now - 1000, id: 'tt0111161', imdbId: 'tt0111161', outcome: 'merged', warnings: [] };
  // The same title and file three times: every job counts, and one has no field.
  const week = [{ ...old, sourceFailures: { subdl: 1 } }, { ...old, sourceFailures: { subdl: 1, zhsubtitle: 5 } }, old,
    { ...old, at: now - 9 * DAY, sourceFailures: { assrt: 9 } }];
  const rep = report.buildReport(week, { from: now - 7 * DAY, to: now + 1 });
  assert.deepEqual(rep.sourceFailures, { jobs: 3, sources: [{ source: 'zhsubtitle', failures: 5, jobs: 1 }, { source: 'subdl', failures: 2, jobs: 2 }] });
  assert.match(report.formatReport(rep), /## Source failures\n3 job\(s\) this week\.\n- zhsubtitle: 5 failure\(s\) in 1 job\(s\)\n- subdl: 2 failure\(s\) in 2 job\(s\)\n\n## Summary/);
  const none = report.buildReport([old], { from: now - 7 * DAY, to: now + 1 });
  assert.equal('sourceFailures' in none, false);
  assert.doesNotMatch(report.formatReport(none), /Source failures/);
});

await test('cues that are only a sound description are not counted as missing Chinese', () => {
  const srt = ['你好\nHi.', '[door slams]', '(laughs)', '- [sighs]\n- [coughs]', '[dramatic music\nplaying]', '好\nOK.', 'No Chinese here.']
    .map((t, i) => `${i + 1}\n00:00:0${i},000 --> 00:00:0${i},500\n${t}\n`).join('\n');
  assert.deepEqual(report.emptyChinese(srt), { cues: 3, empty: 1, longestRun: 1 });
});

await test('a job that finds nothing carries its failed searches into the record', async () => {
  const { run } = await import('../src/pipeline.js');
  const { config } = await import('../src/config.js');
  const realFetch = globalThis.fetch;
  const realBase = config.zhsub.baseUrl;
  config.zhsub.baseUrl = 'http://zhsub.invalid';
  globalThis.fetch = async () => new Response('down', { status: 500 });
  try {
    const error = await run({ imdbId: 'tt0900099', log: () => {} }).then(() => null, (e) => e);
    assert.equal(error?.code, 'NO_SUBTITLES');
    assert.ok(report.jobRecord({ imdbId: 'tt0900099' }, null, { error }).sourceFailures?.zhsubtitle >= 1);
  } finally {
    globalThis.fetch = realFetch;
    config.zhsub.baseUrl = realBase;
  }
});

// ---- Timing labels and the smaller English on the TV (v0.20-M6) ----
const TV_UA = 'Nuvio/1.1.1';
const PHONE_UA = 'NuvioMobile/1.1.0';
const listAs = async (userAgent, id, filename = null, type = 'movie') => (await requestContext.run(
  { baseUrl: 'https://subs.example.test/tok', userAgent }, () => addon.get('subtitles', type, id, filename ? { filename } : {}))).subtitles;
const withEntries = async (on, fn) => {
  const { config } = await import('../src/config.js');
  const old = Object.fromEntries(Object.keys(on).map((k) => [k, config[k]]));
  Object.assign(config, on);
  try {
    await fn(config);
  } finally {
    Object.assign(config, old);
  }
};
const NOT_CHECKED = null;
const OFF = { ...CHECKED, ok: false, points: [{ atMs: 0, offMs: 1400, share: 0.8 }] };

await test('timing labels: not checked and may be off are said, checked is not; only where labels are made', async () => {
  await withEntries({ largeChinese: true, nextEntry: true, entryPinyin: true }, async () => {
    for (const [id, timing, note] of [['tt0900100', NOT_CHECKED, 'timing not checked'], ['tt0900101', OFF, 'timing may be off'], ['tt0900102', CHECKED, null]]) {
      save(id, null, { alt: true, timing });
      const own = (n) => [n, note].filter(Boolean).join(', ');
      assert.deepEqual((await listAs('', id)).map((s) => s.label), [
        `Chinese-English (${own('large Chinese')})`,
        note ? `Chinese-English (${note})` : 'Chinese-English',
        'Chinese-English (alt timing)',
        'Chinese-English (wrong subtitle? try next)',
        `Chinese-English (${own('pinyin')})`,
      ], id);
    }
  });
});

await test('timing labels: a result saved before there was any timing is not checked', async () => {
  save('tt0900103', null);
  const key = jobKey(parseVideoId('tt0900103'), null);
  writeFileSync(path.join(process.env.RESULTS_DIR, `${key}.meta.json`), JSON.stringify({ at: Date.now(), degraded: false }));
  assert.equal((await listAs('', 'tt0900103'))[0].label, 'Chinese-English (timing not checked)');
});

await test('timing labels: with a name that says no version, a checked subtitle is not called a guess', async () => {
  const name = 'S01E01.mkv';
  for (const [id, timing, label] of [
    ['tt0900104', NOT_CHECKED, 'Chinese-English (timing not checked, timing is a guess)'],
    ['tt0900105', OFF, 'Chinese-English (timing may be off, timing is a guess)'],
    ['tt0900106', CHECKED, 'Chinese-English'],
  ]) {
    save(id, name, { timing });
    assert.equal((await listAs('', id, name))[0].label, label, id);
  }
});

await test('timing labels: none while the search is still running', async () => {
  const { config } = await import('../src/config.js');
  const realFetch = globalThis.fetch;
  config.opensubtitles.apiKey = 'test';
  globalThis.fetch = () => new Promise(() => {});
  try {
    assert.equal((await listAs('', 'tt0900107'))[0].label, 'Chinese-English');
  } finally {
    globalThis.fetch = realFetch;
    config.opensubtitles.apiKey = '';
  }
});

await test('timing labels: never on a YouTube entry', async () => {
  const { trackFile } = await import('../src/youtube.js');
  const { gzipSync } = await import('node:zlib');
  mkdirSync(path.dirname(trackFile('huayu-m6')), { recursive: true });
  writeFileSync(trackFile('huayu-m6'), gzipSync(JSON.stringify({ name: 'Mock', year: '1999', imdb: null, episodes: { '1:1': { video: 'abc', lang: 'zh-HK', cues: [[1000, 1000, '你好']] } } })));
  save('huayu-m6:1:1', null, { timing: NOT_CHECKED });
  assert.deepEqual((await listAs('', 'huayu-m6:1:1', null, 'series')).map((s) => s.label), ['Chinese-English']);
});

await test("Nuvio's TV app: the SRT with .wait first, the smaller English second; a phone keeps large Chinese first", async () => {
  await withEntries({ largeChinese: true, nextEntry: true }, async (config) => {
    save('tt0900110', null, { alt: true });
    const names = (subs) => subs.map((s) => [s.url.split('/').at(-1), s.label]);
    for (const ua of [TV_UA, 'NuvioTV/1.2.0']) {
      assert.deepEqual(names(await listAs(ua, 'tt0900110')), [
        ['Chinese-English.wait.zh.srt', 'Chinese-English'],
        ['Chinese-English.large.zh.ass', 'Chinese-English (smaller English)'],
        ['Chinese-English.wait.alt.zh.srt', 'Chinese-English (alt timing)'],
        ['Chinese-English.wait.next.zh.srt', 'Chinese-English (wrong subtitle? try next)'],
      ], ua);
    }
    for (const ua of [PHONE_UA, '']) {
      assert.deepEqual(names(await listAs(ua, 'tt0900110')), [
        ['Chinese-English.large.zh.ass', 'Chinese-English (large Chinese)'],
        ['Chinese-English.zh.srt', 'Chinese-English'],
        ['Chinese-English.alt.zh.srt', 'Chinese-English (alt timing)'],
        ['Chinese-English.next.zh.srt', 'Chinese-English (wrong subtitle? try next)'],
      ], ua);
    }
    // A guessed version: the TV's other-version entry stays the SRT that waits.
    save('tt0900111', 'S01E01.mkv', { alt: true, timing: NOT_CHECKED });
    const guessed = await listAs(TV_UA, 'tt0900111', 'S01E01.mkv');
    assert.equal(guessed[1].label, 'Chinese-English (smaller English, timing not checked, timing is a guess)');
    assert.ok(guessed[2].url.endsWith('/Chinese-English.wait.alt.zh.srt'), guessed[2].url);
    config.largeChinese = false;
    for (const ua of [TV_UA, PHONE_UA]) assert.ok((await listAs(ua, 'tt0900110')).every((s) => !s.url.endsWith('.ass')), ua);
  });
});

console.log(`\n${passed} passed`);
process.exit(0);
