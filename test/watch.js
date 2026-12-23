// A better subtitle found by itself, and the monthly summary.
// Run: node test/watch.js
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-watch-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
process.env.PREFETCH_NEXT_EPISODE = 'false';
process.env.TRANSLATE_MONTHLY_LIMIT_USD = '';
process.env.ZHSUB_URL = '';
process.env.NOTIFY_URL = '';
for (const k of ['OPENSUBTITLES_API_KEY', 'SUBDL_API_KEY', 'ASSRT_TOKEN', 'DEEPL_API_KEY', 'ANTHROPIC_API_KEY', 'WYZIE_API_KEY', 'SUBSOURCE_API_KEY']) process.env[k] = '';
mkdirSync(process.env.RESULTS_DIR, { recursive: true });
mkdirSync(process.env.LOGS_DIR, { recursive: true });

const { config } = await import('../src/config.js');
const { mockSubs } = await import('./mock-subs.js');
const jobs = await import('../src/jobs.js');
const report = await import('../src/report.js');
const watch = await import('../src/watch.js');

const m = mockSubs();
// The notification address, on top of the mocked sources.
const NOTIFY = 'https://ntfy.invalid/secret-topic';
const posts = [];
let notifyFails = null;
const sources = globalThis.fetch;
let downloadStatus = null;
globalThis.fetch = async (url, opts) => {
  if (String(url) === NOTIFY) {
    posts.push({ method: opts.method, type: opts.headers['Content-Type'], body: opts.body });
    if (notifyFails) return notifyFails();
    return new Response('ok');
  }
  if (downloadStatus && String(url).includes('api.opensubtitles.com') && String(url).endsWith('/download')) {
    return new Response('You have downloaded your allowed 100 subtitles', { status: downloadStatus });
  }
  return sources(url, opts);
};

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};
const DAY = 24 * 3600 * 1000;
const imdb = (n) => `tt${String(n).padStart(7, '0')}`;
const video = (n) => ({ imdbId: imdb(n), season: null, episode: null });
const file = (n, ext) => path.join(process.env.RESULTS_DIR, `${jobs.jobKey(video(n), null)}.${ext}`);
const inLogs = (name) => path.join(process.env.LOGS_DIR, name);
const searchesOf = (n) => m.searches.filter((s) => s === n).length;
const lines = [];
const log = (l) => lines.push(l);
// A saved machine translation.
const translated = (n) => {
  writeFileSync(file(n, 'srt'), '1\n00:00:01,000 --> 00:00:02,000\nold\n');
  writeFileSync(file(n, 'meta.json'), JSON.stringify({ mode: 'translated', degraded: true, clean: false, at: Date.now() }));
};
const mode = (n) => JSON.parse(readFileSync(file(n, 'meta.json'), 'utf8')).mode;
const record = (n, outcome, at = Date.now()) => writeFileSync(inLogs('jobs.jsonl'), `${JSON.stringify({ at, id: imdb(n), imdbId: imdb(n), season: null, episode: null, file: null, outcome, warnings: [] })}\n`, { flag: 'a' });
const reset = () => {
  for (const d of [process.env.RESULTS_DIR, process.env.LOGS_DIR, process.env.CACHE_DIR]) {
    rmSync(d, { recursive: true, force: true });
    mkdirSync(d, { recursive: true });
  }
  lines.length = 0;
  posts.length = 0;
  m.searches.length = 0;
};

await test('a translated result and a title with no Chinese are searched again and replaced; others are left alone', async () => {
  reset();
  config.notifyUrl = NOTIFY;
  m.titles.set(1, ['A']);
  m.titles.set(2, ['B']);
  m.titles.set(3, ['C']);
  translated(1);
  await watch.notePlay(video(1), null);
  record(2, 'nothing'); // played before watch.json existed: from the job records
  translated(3);
  writeFileSync(file(3, 'meta.json'), JSON.stringify({ mode: 'merged', clean: true, at: Date.now() }));
  await watch.notePlay(video(3), null);
  assert.deepEqual(await watch.watchTick(log), { checked: 2, upgraded: 2, quota: false });
  assert.equal(mode(1), 'bilingual');
  assert.equal(mode(2), 'bilingual');
  assert.equal(searchesOf(3), 0);
  assert.equal(m.translatorCalls.length, 0);
  const up = await report.readUpgrades();
  assert.deepEqual(up.map((u) => [u.title, u.from, u.to]).sort(), [['Mock Film', 'nothing', 'bilingual'], ['Mock Film', 'translated', 'bilingual']]);
  assert.match(up[0].date, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(posts, Array(2).fill({ method: 'POST', type: 'text/plain; charset=utf-8', body: 'Mock Film' }));
  assert.ok(!lines.join('\n').includes('secret-topic'));
});

await test('a player\'s search is noted as a play', async () => {
  reset();
  m.titles.set(4, ['A']);
  await jobs.ensure(video(4), null, () => {}, { videoHash: 'abc', videoSize: 5 });
  await watch.candidates();
  const item = JSON.parse(readFileSync(inLogs('watch.json'), 'utf8')).items[jobs.jobKey(video(4), null)];
  assert.equal(item.videoHash, 'abc');
  assert.ok(item.playedAt > 0);
});

await test('at most 5 a day, longest unchecked first, once a day, only titles played in the last 30 days', async () => {
  reset();
  config.notifyUrl = '';
  const ids = [11, 12, 13, 14, 15, 16, 17];
  const now = Date.now();
  for (const [i, n] of ids.entries()) {
    translated(n);
    await watch.notePlay(video(n), null, {}, now - i * 1000); // nothing to find
  }
  translated(18);
  await watch.notePlay(video(18), null, {}, now - 31 * DAY);
  assert.equal((await watch.watchTick(log, now)).checked, 5);
  assert.deepEqual(ids.filter((n) => searchesOf(n)), [11, 12, 13, 14, 15]);
  assert.equal(mode(11), 'translated');
  assert.equal(await watch.watchTick(log, now + DAY / 2), null);
  m.searches.length = 0;
  assert.equal((await watch.watchTick(log, now + DAY)).checked, 5);
  assert.deepEqual(ids.filter((n) => searchesOf(n)), [11, 12, 13, 16, 17]);
  assert.equal(searchesOf(18), 0);
  assert.equal(posts.length, 0, 'no address, no notification');
});

await test('the day stops at the first quota error', async () => {
  reset();
  const now = Date.now();
  for (const n of [21, 22]) {
    m.titles.set(n, ['A']);
    translated(n);
  }
  await watch.notePlay(video(21), null, {}, now);
  await watch.notePlay(video(22), null, {}, now - 1000);
  downloadStatus = 406;
  try {
    assert.deepEqual(await watch.watchTick(log, now), { checked: 1, upgraded: 0, quota: true });
  } finally {
    downloadStatus = null;
  }
  assert.equal(searchesOf(22), 0);
  assert.equal(mode(21), 'translated');
});

await test('nothing is searched while a player\'s search runs; the same title then waits for this one', async () => {
  reset();
  m.titles.set(31, ['A']);
  m.titles.set(32, ['B']);
  translated(32);
  await watch.notePlay(video(32), null);
  let open;
  m.hold.set(31, new Promise((r) => { open = r; }));
  const playing = jobs.ensure(video(31), null, () => {});
  const tick = watch.watchTick(log);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(searchesOf(32), 0);
  open();
  await playing;
  assert.equal((await tick).upgraded, 1);
  m.hold.delete(31);
});

await test('a failed notification is one line without the address', async () => {
  for (const fail of [() => new Response('no', { status: 500 }), () => { throw new TypeError(`Failed to parse URL from ${NOTIFY}`); }]) {
    reset();
    config.notifyUrl = NOTIFY;
    notifyFails = fail;
    m.titles.set(41, ['A']);
    translated(41);
    await watch.notePlay(video(41), null);
    assert.equal((await watch.watchTick(log)).upgraded, 1);
    assert.equal(lines.filter((l) => l.startsWith('notification failed')).length, 1);
    assert.ok(!lines.join('\n').includes('secret-topic'));
  }
  notifyFails = null;
  config.notifyUrl = '';
});

await test('the monthly summary, and its place at the end of the first weekly report of a month', async () => {
  reset();
  const at = (month, day) => new Date(2026, month - 1, day, 12).getTime();
  record(51, 'merged', at(11, 2));
  record(52, 'translated', at(11, 3));
  record(53, 'nothing', at(11, 4));
  record(54, 'merged', at(10, 30)); // another month
  writeFileSync(inLogs('jobs.jsonl'), `${JSON.stringify({ at: at(11, 5), id: imdb(55), imdbId: imdb(55), file: null, outcome: 'failed: x', warnings: [], sourceFailures: { assrt: 2 } })}\n`, { flag: 'a' });
  await report.recordUpgrade({ title: 'Mock Film', from: 'translated', to: 'merged' }, at(11, 29));
  writeFileSync(inLogs('spend.json'), JSON.stringify({ month: '2026-11', usd: 0.5, translations: 3 }));
  await report.monthTick(log, at(11, 30)); // writes October's, and notes November's spend so far
  // the month's figures were noted before the first translation of December
  writeFileSync(inLogs('spend.json'), JSON.stringify({ month: '2026-12', usd: 0.1, translations: 1 }));
  const s = await report.monthTick(log, at(12, 1));
  assert.deepEqual([s.month, s.titles, s.human, s.translated, s.none], ['2026-11', 4, 1, 1, 2]);
  assert.deepEqual(s.spend, { usd: 0.5, translations: 3, partial: true });
  assert.deepEqual(s.sourceFailures.sources, [{ source: 'assrt', failures: 2, jobs: 1 }]);
  assert.equal(s.upgrades.length, 1);
  assert.match(readFileSync(inLogs('month-2026-11.md'), 'utf8'), /4 title\(s\) built: 1 human, 1 translated, 2 none\.\nTranslation cost: US\$0\.50, 3 translation/);
  assert.equal(JSON.parse(readFileSync(inLogs('month-2026-11.json'), 'utf8')).human, 1);
  assert.equal(await report.monthTick(log, at(12, 2)), null, 'written once');

  const first = await report.reportFor(at(11, 27), at(12, 4));
  const text = report.formatReport(first);
  assert.match(text, /## Upgraded\n- Mock Film \(2026-11-29\): translated -> merged/);
  assert.ok(text.indexOf('## Month 2026-11') > text.indexOf('## Summary'));
  const later = report.formatReport(await report.reportFor(at(12, 4), at(12, 11)));
  assert.doesNotMatch(later, /## Month|## Upgraded/);
  assert.equal(existsSync(inLogs('spend-months.json')), true);
});

await test('housekeeping starts the daily search', async () => {
  reset();
  m.titles.set(61, ['A']);
  translated(61);
  await watch.notePlay(video(61), null);
  const { startHousekeeping } = await import('../src/housekeeping.js');
  startHousekeeping(log);
  for (let i = 0; i < 500 && mode(61) === 'translated'; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(mode(61), 'bilingual');
});

m.restore();
console.log(`${passed} tests passed`);
