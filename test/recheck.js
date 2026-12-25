// The weekly timing check, with stand-ins for findRuler and measure.
// Run: node test/recheck.js
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-recheck-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
process.env.PREFETCH_NEXT_EPISODE = 'false';
process.env.TRANSLATE_MONTHLY_LIMIT_USD = '';
process.env.ZHSUB_URL = '';
process.env.NOTIFY_URL = '';
for (const k of ['OPENSUBTITLES_API_KEY', 'SUBDL_API_KEY', 'ASSRT_TOKEN', 'DEEPL_API_KEY', 'ANTHROPIC_API_KEY', 'WYZIE_API_KEY', 'SUBSOURCE_API_KEY', 'AIOSTREAMS_URL']) process.env[k] = '';

const { config } = await import('../src/config.js');
const { mockSubs } = await import('./mock-subs.js');
const jobs = await import('../src/jobs.js');
const watch = await import('../src/watch.js');
const { runRecheck, startRecheck, readSync, APART_MS, KEEP } = await import('../src/recheck.js');

const m = mockSubs();
const NOTIFY = 'https://ntfy.invalid/secret-topic';
const PRIVATE = 'https://stream.invalid/secret-key/video.mkv';
const posts = [];
const sources = globalThis.fetch;
let fetched = 0;
globalThis.fetch = async (url, opts) => {
  if (String(url) === NOTIFY) {
    posts.push(opts.body);
    return new Response('ok');
  }
  fetched++;
  return sources(url, opts);
};

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};
const DAY = 24 * 3600 * 1000;
const NOW = new Date(2026, 11, 25, 12).getTime();
const imdb = (n) => `tt${String(n).padStart(7, '0')}`;
const video = (n) => ({ imdbId: imdb(n), season: null, episode: null });
const inLogs = (name) => path.join(config.logsDir, name);
const srtFile = (v, name) => path.join(config.resultsDir, `${jobs.jobKey(v, name)}.srt`);
const SRT = '1\n00:00:01,000 --> 00:00:02,000\nline\n';

const lines = [];
const log = (l) => lines.push(l);
const reset = () => {
  for (const d of [config.resultsDir, config.logsDir, config.cacheDir]) {
    rmSync(d, { recursive: true, force: true });
    mkdirSync(d, { recursive: true });
  }
  lines.length = 0;
  posts.length = 0;
  fetched = 0;
  config.notifyUrl = NOTIFY;
};

// A saved subtitle, played `ago` before NOW.
const play = async (n, ago = 0, { name = `Film.${n}.mkv`, v = video(n) } = {}) => {
  writeFileSync(srtFile(v, name), SRT);
  await watch.notePlay(v, name, { videoSize: 1000 + n }, NOW - ago);
  return name;
};

const points = (...offs) => offs.map((offMs, i) => ({ atMs: i * 1000, offMs, share: 0.9 }));
const FINE = points(0, 100, -200, 500, 0);
// The stand-ins: `offs` maps an IMDb number to its points, or to null (no
// ruler), or to an Error the ruler throws.
const stand = (offs = {}, extra = {}) => {
  const seen = { rulers: [], measured: [], redone: [], slept: [] };
  let current;
  const options = {
    findRuler: async (v, opts) => {
      seen.rulers.push([v.imdbId, opts.filename, opts.videoSize]);
      current = Number(v.imdbId.slice(2));
      const o = offs[current] === undefined ? FINE : offs[current];
      if (o instanceof Error) throw o;
      return o === null ? null : { track: { n: current }, source: 'own' };
    },
    rulerCues: (track) => [{ start: track.n, end: track.n + 1 }],
    measure: async (ruler, cues) => {
      seen.measured.push([ruler[0].start, cues.length]);
      return { ok: true, speed: 1, shiftMs: 0, share: 0.9, points: offs[current] || FINE };
    },
    redo: (v, filename) => seen.redone.push([v.imdbId, filename]),
    sleep: async (ms) => seen.slept.push(ms),
    now: () => NOW,
    log,
    ...extra,
  };
  return { seen, options };
};

await test('files off at two points or more are noted, redone and named in one alert; the saved file is untouched', async () => {
  reset();
  await play(1);
  await play(2, 1000);
  await play(3, 2000);
  await play(4, 3000, { v: { imdbId: imdb(4), season: 1, episode: 2 } });
  writeFileSync(inLogs('jobs.jsonl'), `${JSON.stringify({ at: NOW, imdbId: imdb(1), title: 'Mock Film' })}\n`);
  const { seen, options } = stand({
    1: points(0, 700, null, -2300, 0),
    2: points(0, 900, 100, 500, 0), // one point only
    4: points(600, 600, 600, null, null),
  });
  assert.deepEqual(await runRecheck(options), { checked: 4, off: 2, notChecked: 0 });
  assert.deepEqual(posts, [`Subtitle timing is off\nMock Film: off by up to 2.3 s\n${imdb(4)} S01E02: off by up to 0.6 s`]);
  assert.deepEqual(seen.redone, [[imdb(1), 'Film.1.mkv'], [imdb(4), 'Film.4.mkv']]);
  assert.deepEqual(seen.rulers[0], [imdb(1), 'Film.1.mkv', 1001]);
  assert.deepEqual(seen.measured[0], [1, 1]);
  const { results } = await readSync();
  assert.equal(results.length, 4);
  assert.deepEqual(results[0], { date: '2026-12-25', title: 'Mock Film', off: true, points: points(0, 700, null, -2300, 0), share: 0.9, source: 'own' });
  assert.equal(results[1].off, false);
  assert.equal(readFileSync(srtFile(video(1), 'Film.1.mkv'), 'utf8'), SRT);
  assert.equal(lines.filter((l) => l === 'weekly sync check: 4 checked, 2 off, 0 not checked').length, 1);
  assert.equal(fetched, 0, 'nothing searched, downloaded or translated');
});

await test('nothing off: no alert, one log line with the counts', async () => {
  reset();
  await play(1);
  await play(2, 1000);
  const { seen, options } = stand({ 2: null });
  assert.deepEqual(await runRecheck(options), { checked: 1, off: 0, notChecked: 1 });
  assert.deepEqual(posts, []);
  assert.deepEqual(seen.redone, []);
  assert.deepEqual(lines, ['weekly sync check: 1 checked, 0 off, 1 not checked']);
});

await test('once a week, across a restart', async () => {
  reset();
  await play(1);
  const first = stand();
  assert.equal((await runRecheck(first.options)).checked, 1);
  // A fresh copy of the module, as after a restart: only the file is left.
  const again = await import('../src/recheck.js?restarted');
  const soon = stand({}, { now: () => NOW + 6 * DAY });
  assert.equal(await again.runRecheck(soon.options), null);
  assert.deepEqual(soon.seen.rulers, []);
  await play(1, -7 * DAY);
  const later = stand({}, { now: () => NOW + 7 * DAY });
  assert.equal((await again.runRecheck(later.options)).checked, 1);
});

await test('at most 20 saved subtitles of the last 7 days, the last played first, a minute apart, only when idle', async () => {
  reset();
  for (let n = 1; n <= 23; n++) await play(n, n * 1000);
  await play(30, 8 * DAY);
  await watch.notePlay(video(31), null, {}, NOW); // played, nothing saved: takes no place
  const order = [];
  const { seen, options } = stand({}, { idle: async () => order.push('idle') });
  const ruler = options.findRuler;
  options.findRuler = (...a) => { order.push('ruler'); return ruler(...a); };
  assert.equal((await runRecheck(options)).checked, 20);
  assert.deepEqual(seen.rulers.map((r) => Number(r[0].slice(2))), Array.from({ length: 20 }, (_, i) => i + 1));
  assert.deepEqual(seen.slept, Array(19).fill(APART_MS));
  assert.equal(APART_MS, 60000);
  assert.deepEqual(order, Array(20).fill(['idle', 'ruler']).flat());
});

await test('by itself it waits for a player\'s search to end', async () => {
  reset();
  await play(1);
  m.titles.set(50, ['A']);
  let open;
  m.hold.set(50, new Promise((r) => { open = r; }));
  const playing = jobs.ensure(video(50), null, () => {});
  const { seen, options } = stand();
  const run = runRecheck(options);
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(seen.rulers, []);
  open();
  await playing;
  await run;
  assert.ok(seen.rulers.length >= 1);
  m.hold.delete(50);
});

await test('a ruler that fails and too few trusted points are "not checked", and no address is logged', async () => {
  reset();
  await play(1);
  await play(2, 1000);
  await play(3, 2000);
  const { options } = stand({ 1: new TypeError(`Failed to fetch ${PRIVATE}`), 2: points(null, null, 0, 0, null) });
  assert.deepEqual(await runRecheck(options), { checked: 1, off: 0, notChecked: 2 });
  assert.ok(!lines.join('\n').includes('secret-key'));
  assert.deepEqual(posts, []);
  assert.equal((await readSync()).results.length, 1);
});

await test('a saved file that is gone is left out, or "not checked" when it goes during the run', async () => {
  reset();
  await play(1);
  await play(2, 1000);
  await play(3, 2000);
  rmSync(srtFile(video(1), 'Film.1.mkv'));
  const { seen, options } = stand({}, { sleep: async () => rmSync(srtFile(video(3), 'Film.3.mkv'), { force: true }) });
  assert.deepEqual(await runRecheck(options), { checked: 1, off: 0, notChecked: 1 });
  assert.deepEqual(seen.rulers.map((r) => r[0]), [imdb(2), imdb(3)]);
  assert.equal(seen.measured.length, 1);
});

await test('a redo that fails does not stop the run or the alert', async () => {
  reset();
  await play(1);
  await play(2, 1000);
  const off = points(900, 900, 900, 900, 900);
  const { options } = stand({ 1: off, 2: off }, { redo: async () => { throw new Error(PRIVATE); } });
  assert.deepEqual(await runRecheck(options), { checked: 2, off: 2, notChecked: 0 });
  assert.equal(posts.length, 1);
  assert.ok(!lines.join('\n').includes('secret-key'));
});

await test('only the last 200 results are kept', async () => {
  reset();
  await play(1);
  writeFileSync(inLogs('sync.json'), JSON.stringify({ lastRun: 0, results: Array.from({ length: KEEP }, (_, i) => ({ title: `old ${i}` })) }));
  await runRecheck(stand().options);
  const { results } = await readSync();
  assert.equal(results.length, 200);
  assert.equal(results[0].title, 'old 1');
  assert.equal(results.at(-1).title, imdb(1));
});

await test('startRecheck runs it, and stop ends the checks', async () => {
  reset();
  await play(1);
  const { seen, options } = stand();
  const running = startRecheck({ ...options, firstAfterMs: 5, everyMs: 5 });
  for (let i = 0; i < 200 && !seen.rulers.length; i++) await new Promise((r) => setTimeout(r, 10));
  await new Promise((r) => setTimeout(r, 50));
  running.stop();
  assert.equal(seen.rulers.length, 1, 'not again the same week');
});

m.restore();
rmSync(DATA, { recursive: true, force: true });
console.log(`${passed} tests passed`);
