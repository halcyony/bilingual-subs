// "Wrong subtitle? try next": the list entry, the second best subtitle behind
// its link, and its place in the weekly report. Run: node test/next.js
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync, utimesSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-next-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
process.env.PREFETCH_NEXT_EPISODE = 'false';
process.env.NEXT_ENTRY = '';
process.env.LARGE_CHINESE = '';
process.env.SUBTITLE_LANG = '';
process.env.SUBTITLE_LABEL = '';
process.env.ANSWER_WAIT_MS = '2000';
process.env.SUB_WAIT_MS = '8000';
process.env.TRANSLATE_MONTHLY_LIMIT_USD = '';
process.env.ZHSUB_URL = '';
for (const k of ['OPENSUBTITLES_API_KEY', 'SUBDL_API_KEY', 'ASSRT_TOKEN', 'DEEPL_API_KEY', 'ANTHROPIC_API_KEY', 'WYZIE_API_KEY', 'SUBSOURCE_API_KEY']) process.env[k] = '';
mkdirSync(process.env.RESULTS_DIR, { recursive: true });

const { config } = await import('../src/config.js');
const { mockSubs } = await import('./mock-subs.js');
const jobs = await import('../src/jobs.js');
const report = await import('../src/report.js');
const { buildAddon, requestContext } = await import('../src/addon.js');
const { app } = await import('../bin/server.js');

const m = mockSubs();
let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};
const quiet = () => {};
const imdb = (n) => `tt${String(n).padStart(7, '0')}`;
const video = (n) => ({ imdbId: imdb(n), season: null, episode: null });
const file = (n, ext) => path.join(process.env.RESULTS_DIR, `${jobs.jobKey(video(n), null)}.${ext}`);
const read = (f) => readFileSync(f, 'utf8');
const searchesOf = (n) => m.searches.filter((s) => s === n).length;
const records = async (n) => (await report.readRecords()).filter((r) => r.imdbId === imdb(n));
const until = async (fn) => {
  for (let i = 0; i < 200 && !fn(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(fn(), 'timed out waiting');
};
const gate = () => {
  let open;
  const wait = new Promise((r) => { open = r; });
  return { wait, open };
};
const addon = buildAddon(quiet);
const list = async (n) => (await requestContext.run({ baseUrl: 'https://s.test' }, () => addon.get('subtitles', 'movie', imdb(n)))).subtitles;
const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
const link = async (n, name = 'Chinese-English.next.zh.srt') => {
  const r = await fetch(`http://127.0.0.1:${srv.address().port}/sub/${imdb(n)}/_/${name}`);
  return { cache: r.headers.get('cache-control'), text: await r.text() };
};
const NONE = /没有其他中文字幕\nNo other Chinese subtitles were found\./;

await test('the entry is listed last, after the large one, the plain one and the alt timing; NEXT_ENTRY=false leaves it out', async () => {
  m.titles.set(1, ['A', 'B']);
  const subs = await list(1);
  const ids = subs.map((s) => s.id.replace(`-${imdb(1)}`, ''));
  assert.deepEqual(ids, ['bilingual-large', 'bilingual', 'bilingual-next']);
  assert.deepEqual(subs[2], { id: `bilingual-next-${imdb(1)}`, url: `https://s.test/sub/${imdb(1)}/_/Chinese-English.next.zh.srt`, lang: 'zho', label: 'Chinese-English (wrong subtitle? try next)' });
  writeFileSync(file(1, 'alt.srt'), 'x');
  assert.deepEqual((await list(1)).map((s) => s.id.replace(`-${imdb(1)}`, '')), ['bilingual-large', 'bilingual', 'bilingual-alt', 'bilingual-next']);
  config.nextEntry = false;
  assert.equal((await list(1)).some((s) => s.id.includes('next')), false);
  config.nextEntry = true;
  for (const [v, want] of [['false', false], ['off', false], ['0', false], ['', true]]) {
    process.env.NEXT_ENTRY = v;
    assert.equal((await import(`../src/config.js?${Math.random()}`)).config.nextEntry, want, `NEXT_ENTRY=${v}`);
  }
  // not with the monthly-limit entry
  writeFileSync(file(2, 'fail.json'), JSON.stringify({ at: Date.now(), error: 'x monthly translation limit reached', ttlMs: 60000 }));
  const { LIMIT_REACHED } = await import('../src/translate.js');
  writeFileSync(file(2, 'fail.json'), JSON.stringify({ at: Date.now(), error: LIMIT_REACHED, ttlMs: 60000 }));
  assert.equal((await list(2)).length, 1);
});

await test('the link serves the second best, skipping a copy of the first; the main one is unchanged; nothing is searched twice', async () => {
  m.titles.set(3, ['A', 'A2', 'B']);
  await jobs.ensure(video(3), null, quiet);
  const main = read(file(3, 'srt'));
  assert.match(main, /甲/);
  const meta = read(file(3, 'meta.json'));
  assert.match(JSON.parse(meta).zh, /^opensubtitles:/);
  const stats = await (async () => { try { return read(path.join(process.env.LOGS_DIR, 'stats.json')); } catch { return ''; } })();
  const first = await link(3);
  assert.equal(first.cache, 'max-age=3600');
  assert.match(first.text, /乙/);
  assert.doesNotMatch(first.text, /甲/);
  assert.equal(read(file(3, 'srt')), main);
  assert.equal(read(file(3, 'meta.json')), meta);
  assert.equal(read(file(3, 'next.srt')), first.text);
  const searched = searchesOf(3);
  assert.equal((await link(3)).text, first.text);
  assert.equal(searchesOf(3), searched);
  assert.match((await link(3, 'Chinese-English.zh.srt')).text, /甲/);
  let after = '';
  try { after = read(path.join(process.env.LOGS_DIR, 'stats.json')); } catch {}
  assert.equal(after, stats, 'not counted in the per-app stats');
});

await test('the weekly report lists it as a problem, once, even after a later clean job', async () => {
  const recs = await records(3);
  const asked = recs.filter((r) => r.warnings.some((w) => w.startsWith('viewer asked for another subtitle')));
  assert.equal(asked.length, 1);
  assert.ok(asked[0].warnings.some((w) => w.includes(recs[0].zh)), 'names the first one');
  const later = { ...recs[0], at: Date.now() + 10 };
  const rep = report.buildReport([...recs, later], { from: 0, to: Date.now() + 100 });
  const items = rep.problems.flatMap((p) => p.items);
  assert.equal(items.length, 1);
  assert.match(items[0].reasons.join(), /viewer asked for another subtitle/);
  assert.equal(rep.titles, 1);
});

await test('a title that failed for now keeps its entry in the list; one without subtitles does not', async () => {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const list = async (n) => {
    const r = await fetch(`${base}/subtitles/movie/${imdb(n)}.json`, { headers: { 'user-agent': 'Nuvio/1.1.1' } });
    return { kept: r.headers.get('cache-control'), ...(await r.json()) };
  };
  const text = async (l) => (await fetch(`${base}${new URL(l.subtitles[0].url).pathname}`, { headers: { 'user-agent': 'okhttp/5.3.2' } })).text();
  try {
    m.titles.set(70, ['A']);
    m.failing = true;
    for (const when of ['searched just now', 'remembered']) {
      const l = await list(70);
      assert.equal(l.subtitles.length, 1, when);
      assert.equal(l.subtitles[0].label, config.subtitleLabel);
      assert.match(l.kept, /no-store/);
      assert.match(await text(l), /could not be made just now/, when);
    }
    m.failing = false;
    m.titles.set(71, []);
    assert.deepEqual((await list(71)).subtitles, [], 'nothing exists');
    assert.deepEqual((await list(71)).subtitles, [], 'nothing exists, remembered');
  } finally {
    m.failing = false;
    server.close();
  }
});

await test('a title left empty by a failing site: searched again after a minute, then 10 minutes', async () => {
  const failFile = file(60, 'fail.json');
  const failed = () => JSON.parse(read(failFile));
  const aged = (ms) => writeFileSync(failFile, JSON.stringify({ ...failed(), at: Date.now() - ms }));
  m.titles.set(60, ['A']);
  m.failing = true;
  await jobs.ensure(video(60), null, quiet);
  assert.equal(failed().ttlMs, 60 * 1000, 'the first time');
  const searched = searchesOf(60);
  await jobs.ensure(video(60), null, quiet);
  assert.equal(searchesOf(60), searched, 'not within the minute');
  aged(61 * 1000);
  await jobs.ensure(video(60), null, quiet);
  assert.ok(searchesOf(60) > searched, 'searched again');
  assert.equal(failed().ttlMs, 10 * 60 * 1000, 'the second time');
  aged(11 * 60 * 1000);
  await jobs.ensure(video(60), null, quiet);
  assert.equal(failed().ttlMs, 10 * 60 * 1000, 'the third time');
  aged(11 * 60 * 1000);
  m.failing = false;
  assert.equal((await jobs.ensure(video(60), null, quiet)).ok, true, 'and found once the site works');
  assert.throws(() => read(failFile), /ENOENT/, 'the failure is forgotten');
});

await test('with nothing else: the "none" text, remembered 6 hours; 10 minutes when a source failed', async () => {
  m.titles.set(4, ['A', 'A2']);
  await jobs.ensure(video(4), null, quiet);
  let r = await link(4);
  assert.match(r.text, NONE);
  assert.equal(r.cache, 'no-store');
  assert.equal(JSON.parse(read(file(4, 'next.fail.json'))).ttlMs, 6 * 3600 * 1000);
  const searched = searchesOf(4);
  assert.match((await link(4)).text, NONE);
  assert.equal(searchesOf(4), searched);
  assert.equal((await records(4)).length, 1, 'no record for nothing');

  m.titles.set(5, ['A', 'B']);
  await jobs.ensure(video(5), null, quiet);
  m.failing = true;
  assert.deepEqual(await jobs.ensureNext(video(5), null, quiet), { ok: false });
  assert.match((await link(5)).text, NONE);
  m.failing = false;
  assert.equal(JSON.parse(read(file(5, 'next.fail.json'))).ttlMs, 10 * 60 * 1000);
});

await test('a machine-translated main result: "none" without a search', async () => {
  writeFileSync(file(6, 'srt'), 'x');
  writeFileSync(file(6, 'meta.json'), JSON.stringify({ at: Date.now(), mode: 'translated' }));
  assert.match((await link(6)).text, NONE);
  assert.equal(searchesOf(6), 0);
});

await test('while it runs: "being prepared", never a temporary subtitle, and one run for two requests', async () => {
  m.titles.set(7, ['A', 'B']);
  await jobs.ensure(video(7), null, quiet);
  // a copy saved for another file name, which the main link would borrow
  writeFileSync(path.join(process.env.RESULTS_DIR, 'other.srt'), '1\n00:00:01,000 --> 00:00:02,000\nborrowed\n');
  writeFileSync(path.join(process.env.RESULTS_DIR, 'other.meta.json'), JSON.stringify({ at: Date.now(), video: imdb(7), filename: 'x.mkv' }));
  const g = gate();
  m.hold.set(7, g.wait);
  const before = searchesOf(7);
  config.subWaitMs = 300;
  rmSync(process.env.CACHE_DIR, { recursive: true, force: true });
  const [a, b] = await Promise.all([link(7), link(7)]);
  for (const r of [a, b]) {
    assert.match(r.text, /being prepared/);
    assert.equal(r.cache, 'no-store');
  }
  g.open();
  await jobs.ensureNext(video(7), null, quiet);
  config.subWaitMs = 8000;
  assert.match((await link(7)).text, /乙/);
  assert.equal(searchesOf(7), before + 1);
});

await test('a main search still running is waited for, not repeated', async () => {
  m.titles.set(8, ['A', 'B']);
  const g = gate();
  m.hold.set(8, g.wait);
  const main = jobs.ensure(video(8), null, quiet);
  const next = jobs.ensureNext(video(8), null, quiet);
  await until(() => m.downloads.includes('8 A'));
  assert.equal(searchesOf(8), 1);
  g.open();
  await main;
  assert.equal((await next).ok, true);
  assert.match(read(file(8, 'next.srt')), /乙/);
  assert.equal(searchesOf(8), 2);
});

await test('a rebuild that replaces the main result deletes the second one; one made meanwhile is not kept', async () => {
  m.titles.set(9, ['A', 'B']);
  await jobs.ensure(video(9), null, quiet);
  await jobs.ensureNext(video(9), null, quiet);
  assert.ok(existsSync(file(9, 'next.srt')));
  const old = () => writeFileSync(file(9, 'meta.json'), JSON.stringify({ ...JSON.parse(read(file(9, 'meta.json'))), at: 0 }));
  old();
  assert.equal(await jobs.refreshIfStale(video(9), null, quiet), true);
  assert.equal(existsSync(file(9, 'next.srt')), false);

  // the rebuild finishes while the second search is under way
  rmSync(process.env.CACHE_DIR, { recursive: true, force: true });
  const g = gate();
  m.hold.set('B', g.wait);
  m.titles.set(9, ['A']);
  const before = m.downloads.length;
  m.titles.set(9, ['A', 'B']);
  const next = jobs.ensureNext(video(9), null, quiet);
  await until(() => m.downloads.slice(before).includes('9 B'));
  old();
  m.titles.set(9, ['A']);
  assert.equal(await jobs.refreshIfStale(video(9), null, quiet), true);
  g.open();
  m.hold.delete('B');
  assert.deepEqual(await next, { ok: false, again: true });
  assert.equal(existsSync(file(9, 'next.srt')), false);
  assert.equal(existsSync(file(9, 'next.fail.json')), false);
});

await test('an older result without the file id: found again from the cache, or "none" if that gives another subtitle', async () => {
  for (const n of [10, 11]) {
    m.titles.set(n, ['A', 'B']);
    await jobs.ensure(video(n), null, quiet);
    writeFileSync(file(n, 'meta.json'), JSON.stringify({ at: Date.now(), mode: 'bilingual' }));
  }
  assert.match((await link(10)).text, /乙/);
  writeFileSync(file(11, 'srt'), '1\n00:00:01,000 --> 00:00:02,000\nsomething else\n');
  assert.match((await link(11)).text, NONE);
});

await test('the link never starts a next-episode prefetch; a played second file keeps a recent date', async () => {
  config.prefetchNextEpisode = true;
  const ep = { imdbId: imdb(12), season: 1, episode: 1 };
  m.titles.set(12, ['A', 'B']);
  await jobs.ensureNext(ep, null, quiet);
  assert.equal(await jobs.prefetchSettled(), null);
  config.prefetchNextEpisode = false;
  const f = file(3, 'next.srt');
  utimesSync(f, new Date(0), new Date(0));
  await jobs.ensureNext(video(3), null, quiet);
  assert.ok(statSync(f).mtimeMs > Date.now() - 60000);
});

await test('an AI Chinese file is downloaded when the excluded one was the only human one', async () => {
  m.titles.set(13, ['A', 'C', 'EN']);
  m.ai.add('C');
  await jobs.ensure(video(13), null, quiet);
  assert.equal(m.downloads.includes('13 C'), false, 'not needed for the main one');
  assert.equal((await jobs.ensureNext(video(13), null, quiet)).ok, true);
  assert.match(read(file(13, 'next.srt')), /丙/);
  m.ai.delete('C');
});

assert.deepEqual(m.translatorCalls, []);

await test('"try next" without a main result never translates, and a later normal request still can', async () => {
  config.translate.deeplKey = 'test-key';
  m.titles.set(14, ['EN']);
  assert.deepEqual(await jobs.ensureNext(video(14), null, quiet), { ok: false });
  assert.deepEqual(m.translatorCalls, []);
  assert.equal(existsSync(file(14, 'fail.json')), false, 'nothing remembered about the title');
  assert.equal(JSON.parse(read(file(14, 'next.fail.json'))).ttlMs, 10 * 60 * 1000);
  await jobs.ensure(video(14), null, quiet);
  assert.ok(m.translatorCalls.length > 0);

  // a normal request arriving while the quiet search runs
  m.translatorCalls.length = 0;
  m.titles.set(15, ['EN']);
  const g = gate();
  m.hold.set(15, g.wait);
  const next = jobs.ensureNext(video(15), null, quiet);
  await until(() => m.downloads.includes('15 EN'));
  const normal = jobs.ensure(video(15), null, quiet);
  g.open();
  await Promise.all([next, normal]);
  assert.ok(m.translatorCalls.length > 0, 'the normal request translated');
  config.translate.deeplKey = '';
});

await test('the rejected file does not use up a place under the download limit', async () => {
  const limit = config.maxOpenSubtitlesDownloads;
  config.maxOpenSubtitlesDownloads = 1;
  m.titles.set(16, ['A', 'B']);
  await jobs.ensure(video(16), null, quiet);
  assert.equal(m.downloads.includes('16 B'), false);
  assert.equal((await jobs.ensureNext(video(16), null, quiet)).ok, true);
  assert.match(read(file(16, 'next.srt')), /乙/);
  // the same text under another id is still left out
  config.maxOpenSubtitlesDownloads = 2;
  m.titles.set(17, ['A', 'A2', 'B']);
  config.maxOpenSubtitlesDownloads = 1;
  await jobs.ensure(video(17), null, quiet);
  config.maxOpenSubtitlesDownloads = 2;
  assert.equal((await jobs.ensureNext(video(17), null, quiet)).ok, true);
  assert.match(read(file(17, 'next.srt')), /乙/);
  assert.doesNotMatch(read(file(17, 'next.srt')), /甲/);
  config.maxOpenSubtitlesDownloads = limit;
});

await test('a pack: only the used file is left out, and the pack takes no limited place', async () => {
  const { default: AdmZip } = await import('adm-zip');
  const { toSrt } = await import('../src/subtitle.js');
  const { run } = await import('../src/pipeline.js');
  const srt = (mark) => Buffer.from(toSrt(Array.from({ length: 300 }, (_, i) => {
    const start = 5000 + i * 4000 + ((i * 7919) % 1900);
    return { start, end: start + 1500, text: `${mark}你好，我们走吧。\nHello, let us go.` };
  })));
  const zip = (entries) => {
    const z = new AdmZip();
    for (const [name, mark] of entries) z.addFile(name, srt(mark));
    return z.toBuffer();
  };
  const zips = {
    pack: zip([['Show.S01E01.a.srt', '甲'], ['Show.S01E01.b.srt', '乙'], ['Show.S01E02.srt', '丁']]),
    single: zip([['Show.S01E01.srt', '丙']]),
  };
  const before = globalThis.fetch;
  const limit = config.maxSubdlDownloads;
  config.subdl.apiKey = 'test';
  config.maxSubdlDownloads = 1;
  globalThis.fetch = async (url, opts) => {
    const u = new URL(url);
    if (u.host === 'api.subdl.com') {
      const subtitles = u.searchParams.get('languages') === 'EN' ? [] : ['pack', 'single'].map((n) => ({ release_name: `Show.${n}`, language: 'ZH', season: 1, full_season: true, url: `/subtitle/${n}.zip` }));
      return new Response(JSON.stringify({ status: true, subtitles }), { headers: { 'content-type': 'application/json' } });
    }
    if (u.host === 'dl.subdl.com') return new Response(zips[u.pathname.includes('pack') ? 'pack' : 'single']);
    return before(url, opts);
  };
  try {
    const episode = { imdbId: imdb(18), season: 1, episode: 1, log: quiet };
    const ids = async (exclude) => (await run({ ...episode, exclude })).candidates.map((c) => c.id).sort();
    assert.deepEqual(await ids([]), ['subdl:pack#Show.S01E01.a.srt', 'subdl:pack#Show.S01E01.b.srt'], 'one place: the pack alone');
    assert.deepEqual(await ids(['subdl:pack#Show.S01E01.a.srt']), ['subdl:pack#Show.S01E01.b.srt', 'subdl:single']);
  } finally {
    globalThis.fetch = before;
    config.subdl.apiKey = '';
    config.maxSubdlDownloads = limit;
  }
});

await test('an older result made without sound tags is still recognised, from the cache alone', async () => {
  m.tagged = true;
  m.titles.set(19, ['Z', 'Y', 'EN']);
  config.soundTags = false;
  await jobs.ensure(video(19), null, quiet);
  config.soundTags = true;
  const meta = JSON.parse(read(file(19, 'meta.json')));
  assert.equal(meta.mode, 'merged');
  assert.doesNotMatch(read(file(19, 'srt')), /door slams/);
  const used = read(file(19, 'srt')).includes('丁') ? '戊' : '丁';
  writeFileSync(file(19, 'meta.json'), JSON.stringify({ at: Date.now(), mode: 'merged' }));
  const downloads = m.downloads.length;
  assert.equal((await jobs.ensureNext(video(19), null, quiet)).ok, true);
  assert.ok(read(file(19, 'next.srt')).includes(used));
  assert.match(read(file(19, 'next.srt')), /door slams/);
  assert.equal(m.downloads.length, downloads);
  m.tagged = false;
});

await test('an older result made before lines were kept on screen longer is still recognised', async () => {
  const { DEFAULTS } = await import('../src/layout.js');
  DEFAULTS.minMs = 2000; // the mock's cues last 1.5 s
  try {
    m.titles.set(20, ['A', 'B']);
    config.easyReading = false;
    await jobs.ensure(video(20), null, quiet);
    config.easyReading = true;
    const old = read(file(20, 'srt'));
    writeFileSync(file(20, 'meta.json'), JSON.stringify({ at: Date.now(), mode: 'bilingual' }));
    const other = await jobs.ensureNext(video(20), null, quiet);
    assert.equal(other.ok, true);
    assert.equal(read(file(20, 'srt')), old);
    assert.match(read(other.file), old.includes('甲') ? /乙/ : /甲/);
  } finally {
    DEFAULTS.minMs = 1000;
    config.easyReading = true;
  }
});

srv.close();
m.restore();
console.log(`\n${passed} passed`);
process.exit(0);
