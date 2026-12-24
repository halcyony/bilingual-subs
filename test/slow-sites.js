// Not waiting for the slowest site (v0.18-M1): the last search answer and the
// last downloads are left behind once enough is there, and the result is built
// once more when they are done. Mock sites, no network.
// Run: node test/slow-sites.js
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-slow-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
process.env.PREFETCH_NEXT_EPISODE = 'false';
process.env.TRANSLATE_MONTHLY_LIMIT_USD = '';
process.env.SEARCH_GRACE_MS = '150';
process.env.DOWNLOAD_GRACE_MS = '150';
process.env.ZHSUB_URL = 'https://zhsub.mock';
process.env.ZHSUB_TIMEOUT_MS = '10000';
process.env.WYZIE_BASE_URL = 'https://wyzie.mock';
for (const k of ['SUBDL_API_KEY', 'ASSRT_TOKEN', 'DEEPL_API_KEY', 'ANTHROPIC_API_KEY', 'WYZIE_API_KEY', 'SUBSOURCE_API_KEY', 'OPENSUBTITLES_USERNAME', 'OPENSUBTITLES_PASSWORD', 'AIOSTREAMS_URL', 'NOTIFY_URL']) process.env[k] = '';
process.env.OPENSUBTITLES_API_KEY = 'test';

const { config } = await import('../src/config.js');
const { toSrt } = await import('../src/subtitle.js');
const { run } = await import('../src/pipeline.js');
const jobs = await import('../src/jobs.js');

const zh = ['你好，我们走吧。', '这个地方真的很安静。', '他说他会回来的。'];
const en = ['Hello, let us go.', 'This place is really quiet.', 'He said he would come back.'];
// Irregular gaps, so the aligner can tell the cues apart.
const time = (i) => {
  const start = 5000 + i * 4000 + ((i * 7919) % 1900);
  return { start, end: start + 1500 };
};
const srt = (text, n = 300) => toSrt(Array.from({ length: n }, (_, i) => ({ ...time(i), text: text(i) })));
// Cue timing of some other title: nothing lines up with time().
const otherCut = (text) => {
  let t = 12000;
  return toSrt(Array.from({ length: 260 }, (_, i) => {
    const start = t;
    const dur = 700 + ((i * 3571) % 3300);
    t += dur + 200 + ((i * 7477) % 9000);
    return { start, end: start + dur, text: text(i) };
  }));
};
// Each Chinese file has a mark of its own, to tell which one a result used.
const BODY = {
  en: srt((i) => en[i % 3]),
  zh: srt((i) => `甲${zh[i % 3]}`),
  bilingual: srt((i) => `乙${zh[i % 3]}\n${en[i % 3]}`),
  otherCut: otherCut((i) => `丙${zh[i % 3]}`),
};

const EXACT = 'Mock.Film.1999.1080p.BluRay.x264-GRP';
// imdb number -> { os: [{ body, release, hash }], zhsub: [{ body, release }],
// wyzie: [{ body }], holdSearch, holdOsSearch, holdFile: { name: promise } }
const titles = new Map();
const downloads = []; // "<title> <site> <n>"
const json = (o) => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json' } });
const fileBody = async (title, site, n) => {
  const t = titles.get(title);
  const f = t[site][n];
  downloads.push(`${title} ${site} ${n}`);
  await f.hold;
  if (f.fail) return new Response('nope', { status: 404 });
  return new Response(BODY[f.body]);
};
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  if (u.host === 'v3-cinemeta.strem.io') return json({ meta: { name: 'Mock Film', releaseInfo: '1999', country: 'United States' } });
  if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/subtitles')) {
    const title = Number(u.searchParams.get('imdb_id') ?? u.searchParams.get('parent_imdb_id'));
    const t = titles.get(title);
    await t.holdOsSearch;
    const isEn = u.searchParams.get('languages') === 'en';
    const hashQuery = u.searchParams.has('moviehash');
    const data = (t.os || []).map((f, n) => ({ f, n }))
      .filter(({ f }) => (hashQuery ? f.hash : (f.body === 'en') === isEn))
      .map(({ f, n }) => ({ attributes: { subtitle_id: `${title}-${n}`, language: f.body === 'en' ? 'en' : 'zh-cn', download_count: 100 - n, release: f.release || 'Mock.Film.1999', moviehash_match: hashQuery, files: [{ file_id: title * 100 + n, file_name: `${n}.srt` }] } }));
    return json({ data });
  }
  if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/download')) return json({ link: `https://dl.mock/${JSON.parse(opts.body).file_id}` });
  if (u.host === 'dl.mock') {
    const id = Number(u.pathname.slice(1));
    return fileBody(Math.floor(id / 100), 'os', id % 100);
  }
  if (u.host === 'zhsub.mock') {
    const file = /^\/file\/(\d+)\/(\d+)$/.exec(u.pathname);
    if (file) return fileBody(Number(file[1]), 'zhsub', Number(file[2]));
    const title = Number(/tt(\d+)/.exec(u.pathname)[1]);
    const t = titles.get(title);
    await t.holdSearch;
    return json({ subtitles: (t.zhsub || []).map((f, n) => ({ id: `z${title}-${n}`, lang: 'chi', path: `/file/${title}/${n}`, movieReleaseName: f.release || 'Mock.Film.1999', subtitleFileName: `z${n}.srt` })) });
  }
  if (u.host === 'wyzie.mock') {
    if (u.pathname.startsWith('/file/')) return fileBody(Number(u.pathname.split('/')[2]), 'wyzie', 0);
    const title = Number(/\d+/.exec(u.searchParams.get('id'))[0]);
    const isEn = u.searchParams.get('language') === 'en';
    return json((titles.get(title).wyzie || []).filter(() => isEn).map(() => ({ id: `w${title}`, url: `https://wyzie.mock/file/${title}`, language: 'en', release: 'Mock.Film.1999' })));
  }
  return realFetch(url, opts);
};

const gate = () => {
  let open;
  const wait = new Promise((r) => { open = r; });
  return { wait, open };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The promise's value, or a failure when it is still waiting after `ms`.
const within = (p, ms = 4000) => Promise.race([p, sleep(ms).then(() => { throw new Error(`still waiting after ${ms} ms`); })]);
const stillWaiting = async (p, ms = 900) => {
  let done = false;
  p.finally(() => { done = true; }).catch(() => {});
  await sleep(ms);
  return !done;
};
const until = async (fn) => {
  for (let i = 0; i < 500 && !fn(); i++) await sleep(10);
  assert.ok(fn(), 'timed out waiting');
};
const video = (n) => ({ imdbId: `tt${String(n).padStart(7, '0')}`, season: null, episode: null });
const result = (n, ext = 'srt', name = null) => {
  try {
    return readFileSync(path.join(process.env.RESULTS_DIR, `${jobs.jobKey(video(n), name)}.${ext}`), 'utf8');
  } catch {
    return '';
  }
};
const meta = (n) => JSON.parse(result(n, 'meta.json'));
const logs = () => {
  const lines = [];
  return { lines, log: (l) => lines.push(l), text: () => lines.join('\n') };
};
const LEFT = /left behind after \d+(\.\d)? s: /;
const cachedIds = () => readdirSync(process.env.CACHE_DIR).map((d) => {
  try {
    return JSON.parse(readFileSync(path.join(process.env.CACHE_DIR, d, 'index.json'), 'utf8')).id;
  } catch {
    return null;
  }
});

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};

await test('the grace times default to 6 s and come from the environment', async () => {
  assert.equal(config.searchGraceMs, 150);
  assert.equal(config.downloadGraceMs, 150);
  delete process.env.SEARCH_GRACE_MS;
  delete process.env.DOWNLOAD_GRACE_MS;
  const fresh = (await import('../src/config.js?defaults')).config;
  assert.equal(fresh.searchGraceMs, 6000);
  assert.equal(fresh.downloadGraceMs, 6000);
});

await test('a slow search no longer holds the answer; the follow-up takes its better file', async () => {
  const slow = gate();
  titles.set(1, { os: [{ body: 'zh' }, { body: 'en' }], zhsub: [{ body: 'bilingual' }], holdSearch: slow.wait });
  const l = logs();
  const saved = await within(jobs.ensure(video(1), null, l.log));
  assert.equal(saved.mode, 'merged');
  assert.match(result(1), /甲/);
  assert.match(l.text(), /left behind after \d+\.\d s: zhsubtitle/);
  assert.equal(meta(1).degraded, true, 'rebuilt soon if the follow-up is lost');
  // Corrected in v0.18.1: `clean` here made a failing site keep the second best for good.
  assert.equal(meta(1).clean, false);
  // One follow-up: a play meanwhile does not start another rebuild.
  assert.equal(jobs.refreshIfStale(video(1), null, l.log), null);
  // Without a viewer waiting (compare-titles, "try next", prefetch) it waits.
  const all = run({ ...video(1), log: () => {}, translate: false });
  assert.ok(await stillWaiting(all));
  slow.open();
  assert.equal((await all).mode, 'bilingual');
  await until(() => /saved subtitle rebuilt/.test(l.text()));
  assert.match(result(1), /乙/);
  assert.equal(meta(1).mode, 'bilingual');
  assert.equal(meta(1).degraded, false);
});

await test('a slow download no longer holds the answer; it lands in the cache and the follow-up uses it', async () => {
  const slow = gate();
  titles.set(2, { os: [{ body: 'zh' }, { body: 'en' }], zhsub: [{ body: 'bilingual', hold: slow.wait }] });
  const l = logs();
  const saved = await within(jobs.ensure(video(2), null, l.log));
  assert.equal(saved.mode, 'merged');
  assert.match(l.text(), /left behind after \d+\.\d s: zhsubtitle:z2-0/);
  assert.equal(cachedIds().includes('zhsubtitle:z2-0'), false);
  slow.open();
  await until(() => /saved subtitle rebuilt/.test(l.text()));
  assert.ok(cachedIds().includes('zhsubtitle:z2-0'));
  assert.match(result(2), /乙/);
  assert.equal(downloads.filter((d) => d === '2 zhsub 0').length, 1);
});

await test('a late file with the video hash is waited for; others are still left behind', async () => {
  const hashed = gate();
  const other = gate();
  titles.set(3, { os: [{ body: 'zh' }, { body: 'en' }, { body: 'bilingual', hash: true, hold: hashed.wait }], zhsub: [{ body: 'zh', hold: other.wait }] });
  const l = logs();
  const job = jobs.ensure(video(3), null, l.log, { videoHash: 'abc', videoSize: 1 });
  assert.ok(await stillWaiting(job), 'waits for the hash match');
  hashed.open();
  await within(job);
  assert.match(result(3), /乙/);
  assert.match(l.text(), /left behind after [\d.]+ s: zhsubtitle:z3-0$/m);
  other.open();
  await until(() => /saved subtitle rebuilt/.test(l.text()));
});

await test('a late file that matches the release clearly better is waited for', async () => {
  const better = gate();
  const other = gate();
  titles.set(4, { os: [{ body: 'zh' }, { body: 'en' }], zhsub: [{ body: 'bilingual', release: EXACT, hold: better.wait }, { body: 'zh', hold: other.wait }] });
  const l = logs();
  const job = jobs.ensure(video(4), `${EXACT}.mkv`, l.log);
  assert.ok(await stillWaiting(job), 'waits for the better release');
  better.open();
  await within(job);
  assert.match(result(4, 'srt', `${EXACT}.mkv`), /乙/);
  assert.match(l.text(), /left behind after [\d.]+ s: zhsubtitle:z4-1$/m);
  other.open();
  await until(() => /saved subtitle rebuilt/.test(l.text()));
});

await test('with only English there, everything is waited for', async () => {
  // A contrast first: with Chinese there too, the same hold is left behind.
  const first = gate();
  titles.set(5, { os: [{ body: 'zh' }, { body: 'en' }], zhsub: [{ body: 'bilingual', hold: first.wait }] });
  await within(jobs.ensure(video(5), null, () => {}));
  first.open();
  for (const [n, hold] of [[6, 'search'], [7, 'download']]) {
    const slow = gate();
    titles.set(n, { os: [{ body: 'en' }], zhsub: [{ body: 'bilingual', ...(hold === 'download' ? { hold: slow.wait } : {}) }], ...(hold === 'search' ? { holdSearch: slow.wait } : {}) });
    const l = logs();
    const job = jobs.ensure(video(n), null, l.log);
    assert.ok(await stillWaiting(job), hold);
    slow.open();
    assert.equal((await within(job)).mode, 'bilingual');
    assert.doesNotMatch(l.text(), LEFT);
  }
});

await test('a late file that fails leaves the result as it is', async () => {
  const slow = gate();
  titles.set(8, { os: [{ body: 'zh' }, { body: 'en' }], zhsub: [{ body: 'bilingual', hold: slow.wait, fail: true }] });
  const l = logs();
  await within(jobs.ensure(video(8), null, l.log));
  const served = result(8);
  slow.open();
  // Corrected in v0.18.1: it may be saved again, as the same subtitle.
  await until(() => /keeping the saved subtitle: something failed|saved subtitle rebuilt/.test(l.text()));
  assert.equal(result(8), served);
  assert.equal(meta(8).mode, 'merged');
});

await test('the better late file is taken although another late one fails', async () => {
  const slow = gate();
  titles.set(21, { os: [{ body: 'zh' }, { body: 'en' }], zhsub: [{ body: 'bilingual', hold: slow.wait }, { body: 'zh', hold: slow.wait, fail: true }] });
  const l = logs();
  await within(jobs.ensure(video(21), null, l.log));
  assert.match(result(21), /甲/);
  slow.open();
  await until(() => /saved subtitle (rebuilt|:)|keeping the saved/.test(l.text()));
  assert.match(result(21), /乙/, l.text());
});

await test('the follow-up leaves alone what "try next" found, and does not bring back the rejected file', async () => {
  const slow = gate();
  titles.set(22, { os: [{ body: 'zh' }, { body: 'en' }], zhsub: [{ body: 'bilingual', hold: slow.wait }] });
  const l = logs();
  await within(jobs.ensure(video(22), null, l.log));
  const first = result(22);
  const next = jobs.ensureNext(video(22), null, l.log); // the viewer rejects 甲
  await sleep(50);
  slow.open();
  const found = await within(next);
  assert.equal(found.ok, true, l.text());
  await jobs.rebuildsSettled();
  await sleep(200);
  assert.match(readFileSync(found.file, 'utf8'), /乙/);
  assert.equal(result(22), first, 'the main result stays as it was');
});

await test('players are told not to keep a result that is still improving', async () => {
  const { app } = await import('../bin/server.js');
  const { buildAddon, requestContext } = await import('../src/addon.js');
  const slow = gate();
  titles.set(23, { os: [{ body: 'zh' }, { body: 'en' }], zhsub: [{ body: 'bilingual', hold: slow.wait }] });
  const srv = await new Promise((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  const token = config.addonToken ? `/${config.addonToken}` : '';
  const cache = async () => (await realFetch(`http://127.0.0.1:${srv.address().port}${token}/sub/tt0000023/_/Chinese-English.zh.srt`)).headers.get('cache-control');
  const list = () => requestContext.run({ baseUrl: 'https://s.test' }, () => buildAddon(() => {}).get('subtitles', 'movie', 'tt0000023', {}));
  try {
    await within(jobs.ensure(video(23), null, () => {}));
    assert.equal(await cache(), 'no-store');
    assert.equal((await list()).noStore, true);
    slow.open();
    await until(() => /乙/.test(result(23)));
    await jobs.rebuildsSettled();
    await sleep(100);
    assert.equal(await cache(), 'max-age=3600');
    assert.equal((await list()).cacheMaxAge, 6 * 3600);
  } finally {
    srv.close();
  }
});

await test('when what is there turns out unusable, the late file is waited for before giving up', async () => {
  const slow = gate();
  titles.set(9, { os: [{ body: 'otherCut' }, { body: 'en' }], zhsub: [{ body: 'bilingual', hold: slow.wait }] });
  const l = logs();
  const job = jobs.ensure(video(9), null, l.log);
  assert.ok(await stillWaiting(job));
  assert.match(l.text(), LEFT);
  slow.open();
  assert.equal((await within(job)).mode, 'bilingual');
  assert.match(l.text(), /Nothing usable without what was left behind/);
});

await test('OpenSubtitles is not left behind when it may have the video hash', async () => {
  // Wyzie has the English, zhsubtitle the Chinese: enough without OpenSubtitles.
  config.wyzie.apiKey = 'test';
  const set = (n, hold) => titles.set(n, { os: [], zhsub: [{ body: 'zh' }], wyzie: [{ body: 'en' }], holdOsSearch: hold });
  const slow = gate();
  set(10, slow.wait);
  const l = logs();
  await within(jobs.ensure(video(10), null, l.log));
  assert.match(l.text(), /left behind after [\d.]+ s: opensubtitles/);
  slow.open();
  await until(() => /saved subtitle rebuilt/.test(l.text()));
  const again = gate();
  set(11, again.wait);
  const l2 = logs();
  const job = jobs.ensure(video(11), null, l2.log, { videoHash: 'abc', videoSize: 1 });
  assert.ok(await stillWaiting(job));
  again.open();
  await within(job);
  assert.doesNotMatch(l2.text(), LEFT);
  // Nor when the file name has an episode title to check against it.
  const titled = gate();
  set(13, titled.wait);
  const l3 = logs();
  const episode = { ...video(13), season: 1, episode: 2 };
  const third = jobs.ensure(episode, 'Mock.Show.S01E02.The.Silver.Lantern.1080p.WEB.mkv', l3.log);
  assert.ok(await stillWaiting(third));
  titled.open();
  assert.equal((await within(third)).ok, true);
  assert.doesNotMatch(l3.text(), LEFT);
  config.wyzie.apiKey = '';
});

globalThis.fetch = realFetch;
console.log(`\n${passed} passed`);
process.exit(0);
