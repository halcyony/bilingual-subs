// The weekly timing check, mostly with stand-ins for findRuler and measure.
// Run: node test/recheck.js
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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
const { runRecheck, startRecheck, readSync, APART_MS, KEEP, OTHER_TITLE_SHARE } = await import('../src/recheck.js');
const { measure } = await import('../src/measure.js');
const { toSrt } = await import('../src/subtitle.js');
const { makeMkv } = await import('./make-mkv.js');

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
const readIf = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null);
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
  assert.deepEqual(posts, [`Subtitle timing is off\nMock Film: off by up to 2.3 s, nothing better found\n${imdb(4)} S01E02: off by up to 0.6 s, nothing better found`]);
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
  assert.match(posts[0], /off by up to 0\.9 s, not searched again/);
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

await test('titles that are never translated are not rechecked and take no place', async () => {
  reset();
  await play(1);
  await play(2, 1000, { v: { imdbId: imdb(2), season: 1, episode: 2 } });
  await play(3, 2000);
  await play(4, 3000, { v: { imdbId: imdb(4), season: 1, episode: 2 } });
  jobs.neverTranslate.add(imdb(1));
  jobs.neverTranslate.add(`${imdb(2)}:1:2`); // one episode
  jobs.neverTranslate.add(imdb(4)); // a whole show
  try {
    const { seen, options } = stand();
    assert.equal((await runRecheck(options)).checked, 1);
    assert.deepEqual(seen.rulers.map((r) => r[0]), [imdb(3)]);
  } finally {
    jobs.neverTranslate.clear();
  }
});

await test('by itself it also waits for a search for a better subtitle', async () => {
  reset();
  await play(1);
  m.titles.set(51, ['A']);
  let open;
  m.hold.set(51, new Promise((r) => { open = r; }));
  const upgrading = jobs.searchAgain(video(51), null, () => {});
  const { seen, options } = stand();
  const run = runRecheck(options);
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(seen.rulers, []);
  open();
  await upgrading;
  await run;
  assert.ok(seen.rulers.length >= 1);
  m.hold.delete(51);
});

await test('after a redo that saved something the file is measured again', async () => {
  reset();
  for (let n = 1; n <= 4; n++) await play(n, n * 1000);
  const off = points(900, 900, 900, 900, 900);
  const now = { 1: off, 2: off, 3: off, 4: off };
  const asked = [];
  const { seen, options } = stand(now, {
    redo: async (v, filename, file) => {
      const n = Number(v.imdbId.slice(2));
      asked.push([filename, file.videoSize]);
      if (n === 1) now[1] = FINE; // the new file is right
      if (n === 4) return null; // not searched
      return { saved: n !== 3 };
    },
  });
  assert.deepEqual(await runRecheck(options), { checked: 4, off: 4, notChecked: 0 });
  assert.deepEqual(posts[0].split('\n').slice(1).map((l) => l.split(', ')[1]), ['replaced', 'nothing better found', 'nothing better found', 'not searched again']);
  assert.deepEqual(asked[0], ['Film.1.mkv', 1001]);
  assert.equal(seen.measured.length, 6, 'twice for the two that were saved');
  assert.equal(seen.rulers.length, 4, 'the same ruler serves both times');
});

await test('one line per title, "replaced" only when every file of it was', async () => {
  reset();
  await play(1);
  await play(1, 1000, { name: 'Other.copy.mkv' });
  writeFileSync(inLogs('jobs.jsonl'), `${JSON.stringify({ at: NOW, imdbId: imdb(1), title: 'Mock Film' })}\n`);
  let measured = 0;
  const { options } = stand({}, {
    // off (900), fine again; off (1500), still off
    measure: async () => ({ share: 0.9, points: [points(900, 900, 900, 900, 900), FINE, points(1500, 1500, 0, 0, 0), points(1500, 1500, 0, 0, 0)][measured++] }),
    redo: async () => ({ saved: true }),
  });
  await runRecheck(options);
  assert.deepEqual(posts, ['Subtitle timing is off\nMock Film: off by up to 1.5 s, nothing better found']);
});

await test('another title: a low share against the own, full ruler only', async () => {
  const none = points(null, null, 0, null, null);
  const events = (n) => Array.from({ length: n }, (_, i) => ({ startMs: i }));
  const run = async (source, count, share, { method = 'overlap', at = none } = {}) => {
    reset();
    await play(1);
    const { options } = stand({}, {
      findRuler: async () => ({ track: { events: events(count) }, source }),
      rulerCues: () => [],
      measure: async () => ({ share, points: at, method }),
    });
    return runRecheck(options);
  };
  const off = { checked: 1, off: 1, notChecked: 0 };
  const fine = { checked: 1, off: 0, notChecked: 0 };
  const not = { checked: 0, off: 0, notChecked: 1 };
  const mismatch = [`Subtitle timing is off\n${imdb(1)}: does not match the video, nothing better found`];
  assert.equal(OTHER_TITLE_SHARE, 0.75);
  assert.deepEqual(await run('own', 100, 0.74), off);
  assert.deepEqual(posts, mismatch);
  assert.deepEqual(await run('sibling', 100, 0.1), not);
  assert.deepEqual(await run('own', 99, 0.1), not);
  assert.deepEqual(await run('own', 100, 0.75), not);
  assert.deepEqual(await run('own', 100, 0, { method: 'none' }), not);
  // Three points placed: fine by its offsets stays fine, off says why.
  assert.deepEqual(await run('own', 100, 0.6, { at: points(0, 0, 0, null, null) }), fine);
  const far = { at: points(900, 900, 0, null, null) };
  assert.deepEqual(await run('own', 100, 0.6, far), off);
  assert.deepEqual(posts, mismatch);
  for (const [source, share] of [['own', 0.75], ['sibling', 0.6]]) {
    assert.deepEqual(await run(source, 100, share, far), off);
    assert.match(posts[0], /off by up to 0\.9 s/);
  }
});

await test('stop ends a run under way before its next title', async () => {
  reset();
  await play(1);
  await play(2, 1000);
  const off = points(900, 900, 900, 900, 900);
  let running;
  const { seen, options } = stand({ 1: off }, { sleep: async () => {} });
  options.redo = async () => { running.stop(); return { saved: false }; };
  running = startRecheck({ ...options, firstAfterMs: 5, everyMs: 100000 });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(seen.rulers.length, 1);
  assert.deepEqual(posts, []);
});

// ---- with the real src/measure.js -----------------------------------------

// Made-up dialogue: lines of 0.8 to 4.5 s, mostly quick exchanges.
function film(seed, minutes = 90) {
  let a = seed;
  const r = () => (a = (a * 48271) % 2147483647) / 2147483647;
  for (let i = 0; i < 5; i++) r();
  const out = [];
  let t = 5000 + r() * 20000;
  while (t < minutes * 60000) {
    const d = 800 + r() * r() * 3700;
    out.push({ start: Math.round(t), end: Math.round(t + d), text: 'line' });
    const p = r();
    t += d + (p < 0.55 ? 80 + r() * 600 : p < 0.9 ? 700 + r() * 4000 : 5000 + r() * 30000);
  }
  return out;
}
const drifting = (cues) => cues.map((c) => ({ ...c, start: c.start * (25 / 23.976), end: c.end * (25 / 23.976) }));
const trackOf = (cues) => ({ kind: 'text', events: cues.map((c) => ({ startMs: c.start, endMs: c.end })) });

await test('real measure: a drifting file is redone, a right one is not, another title\'s file is reported', async () => {
  reset();
  const saved = { 1: drifting(film(11)), 2: film(22), 3: film(999) };
  for (let n = 1; n <= 3; n++) {
    await play(n, n * 1000);
    writeFileSync(srtFile(video(n), `Film.${n}.mkv`), toSrt(saved[n]));
  }
  const redone = [];
  const done = await runRecheck({
    findRuler: async (v) => ({ track: trackOf(film(11 * Number(v.imdbId.slice(2)))), source: 'own' }),
    measure,
    redo: async (v, filename) => {
      const n = Number(v.imdbId.slice(2));
      redone.push(n);
      if (n !== 1) return { saved: false };
      writeFileSync(srtFile(v, filename), toSrt(film(11)));
      return { saved: true };
    },
    sleep: async () => {},
    now: () => NOW,
    log,
  });
  assert.deepEqual(done, { checked: 3, off: 2, notChecked: 0 });
  assert.deepEqual(redone, [1, 3]);
  const [, first, second] = posts[0].split('\n');
  assert.match(first, new RegExp(`^${imdb(1)}: off by up to [0-9.]+ s, replaced$`));
  assert.equal(second, `${imdb(3)}: does not match the video, nothing better found`);
});

// ---- the server and the lead's check, run as they are ---------------------

// Both get a made-up AIOStreams list and MKV through a fetch of their own.
const aio = path.join(DATA, 'aio');
mkdirSync(aio);
const preload = path.join(aio, 'preload.mjs');
writeFileSync(preload, `
import { appendFileSync, readFileSync } from 'node:fs';
const dir = ${JSON.stringify(aio)};
globalThis.fetch = async (url, opts = {}) => {
  url = String(url);
  if (url === ${JSON.stringify(NOTIFY)}) {
    appendFileSync(dir + '/posts.txt', opts.body + '\\n');
    return new Response('ok');
  }
  const list = /^https:\\/\\/aio\\.invalid\\/secret-key\\/stream\\/movie\\/tt0*(\\d+)\\.json$/.exec(url);
  if (list) {
    const n = list[1];
    const size = readFileSync(dir + '/' + n + '.mkv').length;
    const name = 'Film.' + n + '.mkv';
    return Response.json({ streams: [{ url: 'https://video.invalid/secret-key/' + n, behaviorHints: { filename: name, videoSize: size }, streamData: { type: 'debrid', filename: name, size } }] });
  }
  const video = /^https:\\/\\/video\\.invalid\\/secret-key\\/(\\d+)$/.exec(url);
  if (video) {
    const body = readFileSync(dir + '/' + video[1] + '.mkv');
    const [, a, b] = /bytes=(\\d+)-(\\d+)/.exec(opts.headers.Range);
    const end = Math.min(Number(b), body.length - 1);
    return new Response(body.subarray(Number(a), end + 1), { status: 206, headers: { 'content-range': 'bytes ' + a + '-' + end + '/' + body.length } });
  }
  return new Response('no', { status: 404 });
};
// The weekly check's first run is not waited for.
const later = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => later(fn, ms === 600000 ? 200 : ms, ...rest);
`);
const mkv = (n, cues) => writeFileSync(path.join(aio, `${n}.mkv`), makeMkv({
  durationMs: 91 * 60000,
  tracks: [{ n: 2, language: 'eng' }],
  events: cues.map((c) => ({ track: 2, startMs: c.start, endMs: c.end, data: 'x' })),
}).buffer);
const childEnv = () => ({ ...process.env, AIOSTREAMS_URL: 'https://aio.invalid/secret-key/manifest.json', NOTIFY_URL: NOTIFY, SELF_CHECK: 'off' });
const child = (args, env) => spawn(process.execPath, ['--import', pathToFileURL(preload).href, ...args], { env });
const script = (name) => fileURLToPath(new URL(`../bin/${name}`, import.meta.url));

// The two plays both processes look at, played just now.
const seed = async (titles = 2) => {
  reset();
  mkv(1, film(11));
  mkv(2, film(22));
  for (const [n, cues] of [[1, drifting(film(11))], [2, film(22)]].slice(0, titles)) {
    const size = readFileSync(path.join(aio, `${n}.mkv`)).length;
    writeFileSync(srtFile(video(n), `Film.${n}.mkv`), toSrt(cues));
    await watch.notePlay(video(n), `Film.${n}.mkv`, { videoSize: size }, Date.now() - n * 1000);
  }
};

await test('the server runs the check by itself, redoes what is off, alerts, and stops on SIGTERM', async () => {
  // One play: a second would come a minute later.
  await seed(1);
  const port = await new Promise((r) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port: p } = s.address();
      s.close(() => r(p));
    });
  });
  const server = child([script('server.js')], { ...childEnv(), PORT: String(port), HOST: '127.0.0.1' });
  let out = '';
  server.stdout.on('data', (d) => { out += d; });
  server.stderr.on('data', (d) => { out += d; });
  const exited = new Promise((r) => server.on('exit', r));
  const alerts = path.join(aio, 'posts.txt');
  try {
    for (let i = 0; i < 400 && !readIf(alerts); i++) await new Promise((r) => setTimeout(r, 100));
    const { results } = await readSync();
    assert.equal(results.length, 1, out);
    assert.equal(results[0].off, true);
    assert.equal(results[0].source, 'own');
    // Every subtitle source answers 404 here, so the redo saves nothing.
    assert.match(readIf(alerts), new RegExp(`^Subtitle timing is off\\n${imdb(1)}: off by up to [0-9.]+ s, nothing better found\\n$`), out);
    assert.match(out, /weekly sync check: 1 checked, 1 off, 0 not checked/);
    assert.ok(out.includes(`[${imdb(1)} Film.1.mkv]`), `searched again: ${out}`);
  } finally {
    server.kill('SIGTERM');
  }
  assert.equal(await exited, 0);
  assert.ok(!out.includes('secret-key'), out);
});

await test('check-ruler measures the saved subtitle too, and with --cross the other titles\' rulers', async () => {
  await seed();
  const run = child([script('check-ruler.js'), '8', '--cross'], childEnv());
  let out = '';
  run.stdout.on('data', (d) => { out += d; });
  run.stderr.on('data', (d) => { out += d; });
  assert.equal(await new Promise((r) => run.on('exit', r)), 0, out);
  const offs = '(-?\\d+|-)( (-?\\d+|-)){4}';
  assert.match(out, new RegExp(`${imdb(2)} Film\\.2\\.mkv: ok true, share [01]\\.\\d\\d, speed 1\\.00000, off ${offs} ms, measured in \\d+ ms`));
  assert.match(out, new RegExp(`${imdb(1)} Film\\.1\\.mkv: ok false, share [01]\\.\\d\\d, speed 0\\.95904, off ${offs} ms`));
  const cross = out.split('largest share against the rulers of other titles:')[1];
  const shares = [...cross.matchAll(/: (0\.\d\d) of 1 rulers/g)].map((x) => Number(x[1]));
  assert.equal(shares.length, 2, out);
  assert.ok(shares.every((x) => x < OTHER_TITLE_SHARE), out);
  assert.ok(!out.includes('secret-key') && !out.includes('://'), out);
});

m.restore();
rmSync(DATA, { recursive: true, force: true });
console.log(`${passed} tests passed`);
