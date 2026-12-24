// Background work never makes a viewer wait (v0.18-M8): rebuilds of saved
// subtitles and the daily search for a better one. Mocked sources.
// Run: node test/background.js
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-background-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
process.env.TRACKS_DIR = path.join(DATA, 'tracks');
process.env.PREFETCH_NEXT_EPISODE = 'false';
process.env.TRANSLATE_MONTHLY_LIMIT_USD = '';
process.env.ZHSUB_URL = '';
process.env.NOTIFY_URL = '';
for (const k of ['OPENSUBTITLES_API_KEY', 'SUBDL_API_KEY', 'ASSRT_TOKEN', 'DEEPL_API_KEY', 'ANTHROPIC_API_KEY', 'WYZIE_API_KEY', 'SUBSOURCE_API_KEY']) process.env[k] = '';
for (const d of ['RESULTS_DIR', 'LOGS_DIR', 'TRACKS_DIR']) mkdirSync(process.env[d], { recursive: true });

const { mockSubs } = await import('./mock-subs.js');
const jobs = await import('../src/jobs.js');
const watch = await import('../src/watch.js');

const m = mockSubs();
// On top of the mocked sources: a title's Chinese search can be held.
const held = new Map(); // imdb number -> promise
const sources = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  const u = new URL(url);
  if (u.pathname.endsWith('/subtitles') && u.searchParams.get('languages') !== 'en') {
    const n = Number(u.searchParams.get('imdb_id'));
    const res = sources(url, opts); // counted in m.searches straight away
    await held.get(n);
    return res;
  }
  return sources(url, opts);
};
const hold = (n) => {
  let open;
  held.set(n, new Promise((r) => { open = r; }));
  return () => {
    held.delete(n);
    open();
  };
};

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, what) => {
  for (let i = 0; i < 300 && !fn(); i++) await sleep(10);
  assert.ok(fn(), `timed out waiting for ${what}`);
};
const within = (p, what, ms = 3000) => Promise.race([p, sleep(ms).then(() => { throw new Error(`timed out waiting for ${what}`); })]);
const video = (n) => ({ imdbId: `tt${String(n).padStart(7, '0')}`, season: null, episode: null });
const file = (n, ext) => path.join(process.env.RESULTS_DIR, `${jobs.jobKey(video(n), null)}.${ext}`);
const quiet = () => {};
const searchesOf = (n) => m.searches.filter((s) => s === n).length;
// Saved results, made a month old, so that the next play rebuilds them.
const saved = async (...ns) => {
  for (const n of ns) {
    m.titles.set(n, ['A']);
    assert.equal((await jobs.ensure(video(n), null, quiet)).ok, true);
    writeFileSync(file(n, 'meta.json'), JSON.stringify({ ...JSON.parse(readFileSync(file(n, 'meta.json'), 'utf8')), at: Date.now() - 30 * 24 * 3600 * 1000 }));
  }
  m.searches.length = 0;
};

await test('a viewer gets a place at once while rebuilds run, and only one rebuild runs', async () => {
  await saved(1, 2);
  const open = [hold(1), hold(2)];
  const rebuilds = [1, 2].map((n) => jobs.refreshIfStale(video(n), null, quiet));
  await until(() => searchesOf(1) + searchesOf(2) >= 1, 'a rebuild');
  await sleep(200);
  assert.equal(searchesOf(1) + searchesOf(2), 1, 'one rebuild at a time');
  // Both of the viewers' places are free.
  const openViewer = hold(3);
  m.titles.set(3, ['A']);
  m.titles.set(4, ['A']);
  const viewers = [3, 4].map((n) => jobs.ensure(video(n), null, quiet));
  await until(() => searchesOf(3) === 1 && searchesOf(4) === 1, 'both viewers to start');
  openViewer();
  await within(Promise.all(viewers), 'the viewers');
  open.forEach((o) => o());
  assert.deepEqual(await within(Promise.all(rebuilds), 'the rebuilds'), [true, true]);
});

await test('a rebuild waits while a viewer\'s search runs, the follow-up of a search too', async () => {
  await saved(11, 12);
  const open = hold(13);
  m.titles.set(13, ['A']);
  const viewer = jobs.ensure(video(13), null, quiet);
  await until(() => searchesOf(13) === 1, 'the viewer');
  const rebuild = jobs.refreshIfStale(video(11), null, quiet);
  const followUp = jobs.refreshIfStale(video(12), null, quiet, {}, Promise.resolve());
  await sleep(300);
  assert.equal(searchesOf(11) + searchesOf(12), 0);
  open();
  await within(viewer, 'the viewer');
  assert.deepEqual(await within(Promise.all([rebuild, followUp]), 'the rebuilds'), [true, true]);
});

await test('the rebuild after a report takes none of the viewers\' places', async () => {
  await saved(21);
  const zh = JSON.parse(readFileSync(file(21, 'meta.json'), 'utf8')).zh;
  const openRebuild = hold(21);
  await jobs.reportBad(video(21), null, zh, quiet);
  await until(() => searchesOf(21) === 1, 'the rebuild');
  const openViewer = hold(22);
  m.titles.set(22, ['A']);
  m.titles.set(23, ['A']);
  const viewers = [22, 23].map((n) => jobs.ensure(video(n), null, quiet));
  await until(() => searchesOf(22) === 1 && searchesOf(23) === 1, 'both viewers to start');
  openViewer();
  await within(Promise.all(viewers), 'the viewers');
  openRebuild();
  await within(jobs.rebuildsSettled(), 'the rebuild');
});

await test('"try next" does not wait for a rebuild that has not started', async () => {
  await saved(31, 32);
  m.titles.set(31, ['A', 'B']);
  const open = hold(32);
  const running = jobs.refreshIfStale(video(32), null, quiet);
  await until(() => searchesOf(32) === 1, 'the other rebuild');
  const queued = jobs.refreshIfStale(video(31), null, quiet);
  await sleep(100);
  assert.equal((await within(jobs.ensureNext(video(31), null, quiet), 'the other subtitle')).ok, true);
  open();
  await within(Promise.all([running, queued]), 'the rebuilds');
});

await test('a saved result asked for again is rebuilt', async () => {
  await saved(41);
  assert.equal((await jobs.ensure(video(41), null, quiet)).ok, true);
  await until(() => searchesOf(41) === 1, 'the rebuild');
  await until(() => JSON.parse(readFileSync(file(41, 'meta.json'), 'utf8')).at > Date.now() - 60000, 'the rebuilt result');
});

await test('the daily search: no YouTube show without an IMDb number, and at most 1 YouTube episode', async () => {
  await jobs.rebuildsSettled();
  const track = { cues: Array.from({ length: 20 }, (_, i) => [5000 + i * 4000, 1500, '你好，我们走吧。']) };
  const show = (id, imdb) => writeFileSync(path.join(process.env.TRACKS_DIR, `${id}.json.gz`), gzipSync(JSON.stringify({ name: id, imdb, episodes: { '1:1': track, '1:2': track, '1:3': track } })));
  show('huayu-none', null);
  show('huayu-has', 'tt9999999');
  const now = Date.now();
  const translated = async (v, playedAt) => {
    const key = jobs.jobKey(v, null);
    writeFileSync(path.join(process.env.RESULTS_DIR, `${key}.srt`), '1\n00:00:01,000 --> 00:00:02,000\nold\n');
    writeFileSync(path.join(process.env.RESULTS_DIR, `${key}.meta.json`), JSON.stringify({ mode: 'translated', at: now }));
    await watch.notePlay(v, null, {}, playedAt);
  };
  // Only these: the titles of the tests above are not waiting for anything.
  let i = 0;
  for (const id of ['huayu-none', 'huayu-has']) {
    for (const episode of [1, 2, 3]) await translated({ imdbId: id, season: 1, episode }, now - i++ * 1000);
  }
  for (const n of [51, 52, 53, 54, 55]) await translated(video(n), now - i++ * 1000);
  const list = await watch.candidates(now);
  assert.equal(list.filter((c) => c.video.imdbId === 'huayu-none').length, 0);
  assert.equal(list.filter((c) => c.video.imdbId === 'huayu-has').length, 3);
  m.searches.length = 0;
  assert.equal((await watch.watchTick(quiet, now)).checked, 5);
  assert.deepEqual([51, 52, 53, 54, 55].map(searchesOf), [1, 1, 1, 1, 0], 'four places are left for films');
});

globalThis.fetch = sources;
m.restore();
console.log(`\n${passed} passed`);
process.exit(0);
