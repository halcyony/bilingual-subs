// The status and settings pages: what they show, "This one was wrong" and
// Undo, the saved settings, and who may change anything. Run: node test/pages.js
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-pages-'));
const TOKEN = 'secret-token-123';
Object.assign(process.env, {
  DATA_DIR: DATA,
  CACHE_DIR: path.join(DATA, 'cache'),
  RESULTS_DIR: path.join(DATA, 'results'),
  LOGS_DIR: path.join(DATA, 'logs'),
  ADDON_TOKEN: TOKEN,
  PUBLIC_URL: '',
  PREFETCH_NEXT_EPISODE: 'false',
  NEXT_ENTRY: '',
  LARGE_CHINESE: '',
  SOUND_TAGS: '',
  FILL_GAPS: '',
  TO_SIMPLIFIED: '',
  TRANSLATE_MONTHLY_LIMIT_USD: '3',
  ZHSUB_URL: '',
});
for (const k of ['OPENSUBTITLES_API_KEY', 'SUBDL_API_KEY', 'ASSRT_TOKEN', 'DEEPL_API_KEY', 'ANTHROPIC_API_KEY', 'WYZIE_API_KEY', 'SUBSOURCE_API_KEY']) process.env[k] = '';
mkdirSync(process.env.RESULTS_DIR, { recursive: true });
mkdirSync(process.env.LOGS_DIR, { recursive: true });
const settingsFile = path.join(process.env.LOGS_DIR, 'settings.json');
// Saved by an earlier run: applied when the server is loaded.
writeFileSync(settingsFile, JSON.stringify({ nextEntry: false, 'translate.monthlyLimitUsd': 7, unknown: true }));

const { config } = await import('../src/config.js');
const { mockSubs } = await import('./mock-subs.js');
const jobs = await import('../src/jobs.js');
const { app } = await import('../bin/server.js');
const { loadSettings } = await import('../src/settings.js');

const m = mockSubs();
config.translate.deeplKey = 'test-key'; // a translation would now be possible
let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};
const quiet = () => {};
const imdb = (n) => `tt${String(n).padStart(7, '0')}`;
const video = (n) => ({ imdbId: imdb(n), season: null, episode: null });
const file = (n, name, ext = 'srt') => path.join(process.env.RESULTS_DIR, `${jobs.jobKey(video(n), name)}.${ext}`);
const read = (f) => readFileSync(f, 'utf8');
const meta = (n, name) => JSON.parse(read(file(n, name, 'meta.json')));
const verdicts = () => JSON.parse(read(path.join(process.env.LOGS_DIR, 'verdicts.json')));

const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
const { port } = srv.address();
const base = `http://127.0.0.1:${port}/${TOKEN}`;
const get = async (p) => {
  const r = await fetch(`${base}${p}`, { redirect: 'manual' });
  return { status: r.status, headers: r.headers, text: await r.text() };
};
// node:http, as fetch does not let a test choose Origin and Sec-Fetch-Site.
const post = (p, body, headers = { 'sec-fetch-site': 'same-origin' }) => new Promise((resolve, reject) => {
  const data = typeof body === 'string' ? body : new URLSearchParams(body).toString();
  const req = request({ host: '127.0.0.1', port, method: 'POST', path: `/${TOKEN}${p}`, headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(data), ...headers } }, (res) => {
    let text = '';
    res.on('data', (d) => { text += d; });
    res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location, text }));
  });
  req.on('error', reject);
  req.end(data);
});

await test('saved settings are applied at start; the environment stays the default', async () => {
  assert.equal(config.nextEntry, false);
  assert.equal(config.translate.monthlyLimitUsd, 7);
  const { text } = await get('/settings');
  assert.match(text, /Try next entry: off/);
  assert.match(text, /Server default: on/);
  assert.match(text, /limit \(US\$\): US\$7/);
  assert.match(text, /Server default: US\$3/);
});

await test('a switch and the limit are saved and applied at once; Reset goes back to the environment', async () => {
  const r = await post('/settings', { key: 'largeChinese', value: 'off' });
  assert.deepEqual([r.status, r.location], [303, 'settings']);
  assert.equal(config.largeChinese, false);
  for (const key of ['soundTags', 'fillGaps', 'toSimplified']) {
    await post('/settings', { key, value: 'off' });
    assert.equal(config[key], false);
  }
  await post('/settings', { key: 'translate.monthlyLimitUsd', value: '0' });
  assert.equal(config.translate.monthlyLimitUsd, 0);
  assert.equal(JSON.parse(read(settingsFile))['translate.monthlyLimitUsd'], 0);
  await post('/settings', { key: 'translate.monthlyLimitUsd', reset: '1' });
  assert.equal(config.translate.monthlyLimitUsd, 3);
  for (const key of ['largeChinese', 'nextEntry', 'soundTags', 'fillGaps', 'toSimplified']) {
    await post('/settings', { key, reset: '1' });
    assert.equal(config[key], true);
  }
  assert.deepEqual(JSON.parse(read(settingsFile)), {});
});

await test('phone alerts: one tap makes a private address; a test goes there; off again', async () => {
  assert.match((await get('/settings')).text, /Phone alerts: off/);
  const lines = [];
  const realLog = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  const mocked = globalThis.fetch;
  const sent = [];
  let status = 200;
  globalThis.fetch = async (url, opts) => {
    if (!String(url).startsWith('https://ntfy.sh/')) return mocked(url, opts);
    sent.push([String(url), opts.method, opts.body]);
    return new Response('', { status });
  };
  try {
    await post('/settings', { key: 'notifyUrl', value: 'on' });
    const url = config.notifyUrl;
    assert.match(url, /^https:\/\/ntfy\.sh\/subs-[0-9a-f]{32}$/);
    assert.ok((await get('/settings')).text.includes(url.split('/').pop()), 'the topic to type into the app');
    assert.equal((await post('/settings/test-alert', {}, { 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal(sent.length, 0);
    const r = await post('/settings/test-alert', {});
    assert.deepEqual([r.status, r.location], [303, '../settings?alert=sent']);
    assert.deepEqual(sent, [[url, 'POST', 'Test alert from your subtitle add-on']]);
    assert.equal((await post('/settings/test-alert', {})).status, 400, 'not again within 5 seconds');
    assert.match((await get('/settings?alert=sent')).text, /Test sent/);
    for (const value of ['https://evil.test/x', 'http://169.254.169.254/']) assert.equal((await post('/settings', { key: 'notifyUrl', value })).status, 400);
    assert.equal(config.notifyUrl, url);
    await post('/settings', { key: 'notifyUrl', value: 'off' });
    assert.equal(config.notifyUrl, '');
    assert.ok(!lines.join('\n').includes(url.split('/').pop()), 'the address is not logged');
    await post('/settings', { key: 'notifyUrl', reset: '1' });
  } finally {
    globalThis.fetch = mocked;
    console.log = realLog;
  }
});

await test('unknown keys, extra fields, bad values and large bodies are refused', async () => {
  const before = read(settingsFile);
  for (const body of [
    { key: 'addonToken', value: 'on' },
    { key: '__proto__', value: 'on' },
    { key: 'nextEntry', value: 'off', other: '1' },
    { key: 'nextEntry', value: 'maybe' },
    { key: 'nextEntry' },
    { key: 'nextEntry', value: 'off', reset: '1' },
    'key=nextEntry&value=off&value=on',
    ...['21', '-1', '1e1', 'Infinity', '', ' 5'].map((value) => ({ key: 'translate.monthlyLimitUsd', value })),
  ]) assert.equal((await post('/settings', body)).status, 400, JSON.stringify(body));
  assert.equal((await post('/settings', `key=nextEntry&value=off&x=${'a'.repeat(20000)}`)).status, 413);
  assert.equal(read(settingsFile), before);
  assert.equal(config.nextEntry, true);
  assert.equal(config.translate.monthlyLimitUsd, 3);
});

await test('a POST from another origin changes nothing; GET never changes; no token, no page', async () => {
  const body = { key: 'nextEntry', value: 'off' };
  for (const headers of [{}, { origin: 'https://evil.test' }, { origin: 'null' }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site', origin: `http://127.0.0.1:${port}` }]) {
    assert.equal((await post('/settings', body, headers)).status, 403, JSON.stringify(headers));
    assert.equal((await post('/status/report', { video: imdb(1), file: '', zh: 'x' }, headers)).status, 403);
    assert.equal((await post('/status/undo', { video: imdb(1), zh: 'x' }, headers)).status, 403);
  }
  assert.equal(config.nextEntry, true);
  assert.equal((await post('/settings', body, { origin: `http://127.0.0.1:${port}` })).status, 303);
  assert.equal(config.nextEntry, false);
  await post('/settings', { key: 'nextEntry', reset: '1' });
  await get('/settings?key=nextEntry&value=off');
  assert.equal(config.nextEntry, true);
  for (const p of ['/status', '/settings', '/wrong/status']) {
    assert.equal((await fetch(`http://127.0.0.1:${port}${p}`)).status, 404, p);
  }
});

await test('an unreadable settings file turns translation off rather than using a higher default', async () => {
  writeFileSync(settingsFile, '{broken');
  loadSettings(quiet);
  assert.equal(config.translate.monthlyLimitUsd, 0);
  rmSync(settingsFile);
  loadSettings(quiet);
  assert.equal(config.translate.monthlyLimitUsd, 3);
  // Saving another option keeps it off after a restart, until a limit is saved.
  writeFileSync(path.join(config.logsDir, 'settings.json'), '{');
  loadSettings(quiet);
  const { changeSetting } = await import('../src/settings.js');
  await changeSetting('largeChinese', false);
  loadSettings(quiet);
  assert.equal(config.translate.monthlyLimitUsd, 0);
  assert.equal(config.largeChinese, false);
  await changeSetting('translate.monthlyLimitUsd', undefined);
  await changeSetting('largeChinese', undefined);
  assert.notEqual(config.translate.monthlyLimitUsd, 0);
});

const NASTY = '<script>alert("x")</script>&.mkv';
let first;
await test('status: newest first, escaped, plain words, no token, no store, no scripts', async () => {
  m.titles.set(1, ['A', 'B']);
  m.titles.set(2, ['A']);
  await jobs.ensure(video(1), NASTY, quiet);
  await new Promise((r) => setTimeout(r, 5));
  await jobs.ensure(video(2), 'abcdef123456789.mkv', quiet);
  first = meta(1, NASTY).zh;
  const r = await get('/status');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('access-control-allow-origin'), null);
  assert.ok(r.text.indexOf(imdb(2)) < r.text.indexOf(imdb(1)), 'newest first');
  assert.match(r.text, /Mock Film/);
  assert.match(r.text, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;&amp;\.mkv/);
  assert.doesNotMatch(r.text, /<script/);
  assert.ok(!r.text.includes(TOKEN));
  assert.match(r.text, /Chinese from OpenSubtitles/);
  assert.match(r.text, /not translated by this add-on/);
  assert.match(r.text, /Lines without Chinese: 0\.0% \(0 of 300\)/);
  assert.match(r.text, /Timing is a guess: yes/);
  assert.match(r.text, /This one was wrong/);
  const slash = await get('/status/');
  assert.deepEqual([slash.status, slash.headers.get('location')], [303, '../status']);
});

await test('only a file the title really got can be reported', async () => {
  assert.equal((await post('/status/report', { video: imdb(1), file: NASTY, zh: 'opensubtitles:999' })).status, 400);
  assert.equal((await post('/status/report', { video: 'nope', file: '', zh: first })).status, 400);
  assert.equal(existsSync(path.join(process.env.LOGS_DIR, 'verdicts.json')), false);
});

await test('"This one was wrong": recorded with its hash, rebuilt without it, never translated; Undo brings it back', async () => {
  const hash = meta(1, NASTY).zhHash;
  assert.match(read(file(1, NASTY)), /甲/);
  const r = await post('/status/report', { video: imdb(1), file: NASTY, zh: first });
  assert.deepEqual([r.status, r.location], [303, '../status']);
  assert.deepEqual(verdicts()[imdb(1)].map((v) => [v.id, v.hash]), [[first, hash]]);
  await jobs.rebuildsSettled();
  assert.match(read(file(1, NASTY)), /乙/);
  assert.doesNotMatch(read(file(1, NASTY)), /甲/);
  const page = (await get('/status')).text;
  assert.match(page, /Reported as wrong/);
  assert.match(page, />Undo</);
  // another file name of the same title leaves it out too
  await jobs.ensure(video(1), 'Other.Copy.1080p.WEB.mkv', quiet);
  assert.doesNotMatch(read(file(1, 'Other.Copy.1080p.WEB.mkv')), /甲/);

  assert.equal((await post('/status/undo', { video: imdb(1), zh: first })).status, 303);
  await jobs.rebuildsSettled();
  assert.equal(verdicts()[imdb(1)], undefined);
  assert.match(read(file(1, NASTY)), /甲/);
  assert.doesNotMatch((await get('/status')).text, /Reported as wrong/);
});

await test('nothing else to use: the old subtitle stays, shown as reported', async () => {
  const name = 'abcdef123456789.mkv';
  const before = read(file(2, name));
  m.titles.set(2, ['A', 'A2', 'EN']); // A2 is the same text under another id
  rmSync(process.env.CACHE_DIR, { recursive: true, force: true });
  await post('/status/report', { video: imdb(2), file: name, zh: meta(2, name).zh });
  await jobs.rebuildsSettled();
  assert.equal(read(file(2, name)), before);
  assert.equal(meta(2, name).degraded, true);
  assert.match((await get('/status')).text, /Nothing else was found, so it is still in use/);
  assert.deepEqual(m.translatorCalls, []);
  // once another file appears, the next rebuild takes it
  m.titles.set(2, ['A', 'B']);
  writeFileSync(file(2, name, 'meta.json'), JSON.stringify({ ...meta(2, name), at: 0 }));
  assert.equal(await jobs.refreshIfStale(video(2), name, quiet), true);
  assert.match(read(file(2, name)), /乙/);
});

await test('a search under way when the report arrives is rebuilt afterwards', async () => {
  m.titles.set(3, ['A', 'B']);
  await jobs.ensure(video(3), 'one.1080p.WEB.mkv', quiet);
  const zh = meta(3, 'one.1080p.WEB.mkv').zh;
  let open;
  m.hold.set(3, new Promise((r) => { open = r; }));
  rmSync(process.env.CACHE_DIR, { recursive: true, force: true });
  const running = jobs.ensure(video(3), 'two.1080p.WEB.mkv', quiet);
  for (let i = 0; i < 200 && m.downloads.filter((d) => d === '3 A').length < 2; i++) await new Promise((r) => setTimeout(r, 10));
  await post('/status/report', { video: imdb(3), file: 'one.1080p.WEB.mkv', zh });
  open();
  m.hold.delete(3);
  await running;
  await jobs.rebuildsSettled();
  for (const name of ['one.1080p.WEB.mkv', 'two.1080p.WEB.mkv']) assert.doesNotMatch(read(file(3, name)), /甲/, name);
});

await test('status: a subtitle file that is someone else\'s machine translation is said to be one', async () => {
  const { recordJob } = await import('../src/report.js');
  const cues = '1\n00:00:01,000 --> 00:00:02,000\n甲\nHi\n';
  const ai = await recordJob(video(20), 'ai.mkv', { result: { mode: 'merged', srt: cues, chosen: { id: 'subdl:ai', ai: 'machine_translated flag' } } });
  const human = await recordJob(video(21), 'human.mkv', { result: { mode: 'merged', srt: cues, chosen: { id: 'subdl:human', ai: null } } });
  const ours = await recordJob(video(22), 'ours.mkv', { result: { mode: 'translated', srt: cues, chosen: { id: 'x (claude)', ai: 'machine-translated by claude' } } });
  assert.deepEqual([ai.aiFile, human.aiFile, ours.aiFile], [true, undefined, undefined]);
  const { text } = await get('/status');
  const section = (n) => text.split('<section>').find((s) => s.includes(imdb(n)));
  assert.match(section(20), /Chinese: machine translated by someone else/);
  assert.doesNotMatch(section(20), /existing subtitle file/);
  assert.match(section(21), /existing subtitle file/);
  assert.doesNotMatch(section(21), /someone else/);
  assert.match(section(22), /Chinese: machine translation by claude/);
});

await test('status: titles played from a saved subtitle are listed, the latest first', async () => {
  const { candidates } = await import('../src/watch.js');
  await candidates(); // after every play noted so far
  const DAY = 24 * 60 * 60 * 1000;
  const now = Date.now();
  const record = (n, name, at) => ({ at, id: imdb(n), imdbId: imdb(n), season: null, episode: null, file: name, title: `Film ${n}`, outcome: 'merged', zh: 'subdl:1', en: null, engine: null, warnings: [] });
  writeFileSync(path.join(process.env.LOGS_DIR, 'jobs.jsonl'), [record(30, 'old.mkv', now - 9 * DAY), record(31, 'new.mkv', now - 2 * DAY), record(32, 'fresh.mkv', now - DAY), record(33, 'gone.mkv', now - 70 * DAY)].map((r) => `${JSON.stringify(r)}\n`).join(''));
  const save = (v, name, zh) => {
    const key = jobs.jobKey(v, name);
    writeFileSync(path.join(process.env.RESULTS_DIR, `${key}.srt`), '1\n00:00:01,000 --> 00:00:02,000\n甲\nHi\n');
    writeFileSync(path.join(process.env.RESULTS_DIR, `${key}.meta.json`), JSON.stringify({ at: now - 40 * DAY, mode: 'bilingual', zh }));
  };
  const check = { imdbId: 'tt1375666', season: null, episode: null };
  save(video(34), 'saved.mkv', 'subdl:2'); // no record left of its search
  save(check, null, 'subdl:3');
  const items = [
    [video(30), 'old.mkv', now - 1000],
    [video(32), 'fresh.mkv', now - DAY + 60 * 1000], // fetched right after the search
    [video(34), 'saved.mkv', now - 2000],
    [video(35), 'nothing-saved.mkv', now],
    [check, null, now], // the self-check's own request
  ];
  writeFileSync(path.join(process.env.LOGS_DIR, 'watch.json'), JSON.stringify({ items: Object.fromEntries(items.map(([v, name, playedAt]) => [jobs.jobKey(v, name), { video: v, filename: name, playedAt }])) }));
  const { text } = await get('/status');
  const sections = text.split('<section>').slice(1);
  assert.deepEqual(sections.map((s) => /tt\d{7}/.exec(s)[0]), [30, 34, 32, 31, 33].map(imdb));
  const played = sections.map((s) => s.includes('Played from the saved subtitle'));
  assert.deepEqual(played, [true, true, false, false, false]);
  assert.match(sections[1], /One file with both languages/);
  assert.match(sections[1], /This one was wrong/);
  // an unreadable watch.json leaves the searched titles
  writeFileSync(path.join(process.env.LOGS_DIR, 'watch.json'), '{');
  const after = (await get('/status')).text;
  assert.deepEqual(after.split('<section>').slice(1).map((s) => /tt\d{7}/.exec(s)[0]), [32, 31, 30, 33].map(imdb));
});

await test('status: each title says how its timing was checked', async () => {
  const points = (...off) => off.map((offMs, i) => ({ atMs: i * 1000, offMs, share: 0.8 }));
  const cases = [
    [40, null, 'not checked'],
    [41, undefined, 'not checked'],
    [42, { ruler: 'own', ok: true, share: 0.9, points: points(20, -40), speed: 1 }, 'checked against the video'],
    [43, { ruler: 'sibling', ok: true, share: 0.9, points: points(20), speed: 1 }, 'checked against another copy of the same length'],
    [44, { ruler: 'own', ok: false, share: 0.6, points: points(200, -1430, null, 900), speed: 1 }, 'off by up to 1.4 s'],
    [45, { ruler: 'sibling', ok: false, share: 0.1, points: points(null, null), speed: 1 }, 'may be off'],
    [46, { ruler: 'own', ok: false, share: 0.1, points: points(100, -200), speed: 1 }, 'may be off'],
  ];
  writeFileSync(path.join(process.env.LOGS_DIR, 'watch.json'), JSON.stringify({ items: {} }));
  writeFileSync(path.join(process.env.LOGS_DIR, 'jobs.jsonl'), cases.map(([n]) => `${JSON.stringify({ at: Date.now() - n * 1000, id: imdb(n), imdbId: imdb(n), season: null, episode: null, file: 'S01E01.mkv', title: `Film ${n}`, outcome: 'merged', zh: 'subdl:1', en: null, engine: null, warnings: [] })}\n`).join(''));
  for (const [n, timing] of cases) {
    writeFileSync(file(n, 'S01E01.mkv'), '1\n00:00:01,000 --> 00:00:02,000\n甲\nHi\n');
    writeFileSync(file(n, 'S01E01.mkv', 'meta.json'), JSON.stringify({ at: Date.now(), mode: 'merged', zh: 'subdl:1', timing }));
  }
  const sections = (await get('/status')).text.split('<section>').slice(1);
  for (const [n, timing, want] of cases) {
    const s = sections.find((x) => x.includes(imdb(n)));
    assert.deepEqual(s.match(/<p>Timing: [^<]*<\/p>/g), [`<p>Timing: ${want}</p>`], imdb(n));
    // A name that says no version is a guess only while not checked as right.
    assert.match(s, timing?.ok ? /Timing is a guess: no/ : /Timing is a guess: yes/, imdb(n));
  }
});

srv.close();
m.restore();
console.log(`\n${passed} tests passed`);
