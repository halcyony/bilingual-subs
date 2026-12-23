// The real name of a scrambled file from the owner's AIOStreams
// (src/aiostreams.js, src/names.js). Run: node test/aiostreams.js
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-aio-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
process.env.PREFETCH_NEXT_EPISODE = 'false';
process.env.ANSWER_WAIT_MS = '8000';
process.env.ZHSUB_URL = '';
process.env.ADDON_TOKEN = 'tok';
process.env.AIOSTREAMS_URL = '';
for (const k of ['OPENSUBTITLES_API_KEY', 'SUBDL_API_KEY', 'ASSRT_TOKEN', 'DEEPL_API_KEY', 'ANTHROPIC_API_KEY', 'WYZIE_API_KEY', 'SUBSOURCE_API_KEY']) process.env[k] = '';
mkdirSync(process.env.RESULTS_DIR, { recursive: true });

const { config } = await import('../src/config.js');
const { baseOf, releaseNames, testLink } = await import('../src/aiostreams.js');
const { askRealName, realNameOf, noteName } = await import('../src/names.js');
const { mockSubs } = await import('./mock-subs.js');
const jobs = await import('../src/jobs.js');
const { buildAddon, requestContext } = await import('../src/addon.js');
const { app } = await import('../bin/server.js');

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};
const imdb = (n) => `tt${String(n).padStart(7, '0')}`;
const video = (n, season = null, episode = null) => ({ imdbId: imdb(n), season, episode });
const SCRAMBLED = 'GF5SciVAxYMFuCMoVKRsU7UiOPfnWswq.mkv';
const REAL = 'Mock.Film.1999.Extended.Cut.BluRay.REMUX-GRP';
const SECRET = 'private-user/private-pass';

// A stand-in for AIOStreams: both names only for a user agent starting "AIO".
const asked = [];
let streams = [];
let mode = 'ok';
const aio = createServer((req, res) => {
  asked.push(req.url);
  if (mode === 'down') { res.statusCode = 503; return res.end('x'); }
  res.setHeader('content-type', 'application/json');
  if (req.url === `/stremio/${SECRET}/manifest.json`) return res.end(JSON.stringify({ name: 'AIO', resources: ['stream'] }));
  const both = req.headers['user-agent'].startsWith('AIO');
  res.end(JSON.stringify({ streams: streams.map(([filename, folderName]) => ({ behaviorHints: { filename }, ...(both && { streamData: { filename, folderName } }) })) }));
});
await new Promise((r) => aio.listen(0, '127.0.0.1', r));
const LINK = `http://127.0.0.1:${aio.address().port}/stremio/${SECRET}/manifest.json`;
const lines = [];
const log = (l) => lines.push(l);

await test('only an add-on link is accepted', () => {
  assert.equal(baseOf('stremio://aio.test/stremio/u/p/manifest.json'), 'https://aio.test/stremio/u/p');
  assert.equal(baseOf(' https://aio.test/stremio/u/p/manifest.json?x=1 '), 'https://aio.test/stremio/u/p');
  for (const bad of ['', 'aio.test', 'https://aio.test/', 'https://aio.test/manifest.json', 'file:///a/manifest.json', 'https://a:b@aio.test/s/manifest.json', null]) assert.equal(baseOf(bad), null, String(bad));
});

await test('nothing is asked without a link, or for a name that is not scrambled', async () => {
  assert.equal(await askRealName(video(1), SCRAMBLED, log), null);
  config.aiostreamsUrl = LINK;
  assert.equal(await askRealName(video(1), 'Film.1999.1080p.BluRay-X.mkv', log), null);
  assert.equal(asked.length, 0);
});

await test('the release of exactly this file, asked once and remembered', async () => {
  streams = [['Other9f8e7d6c5b4a.mkv', 'Mock.Film.1999.DVDRip-OLD'], [SCRAMBLED, REAL], [SCRAMBLED, REAL]];
  assert.deepEqual((await releaseNames(video(1), SCRAMBLED)).names, [REAL]);
  asked.length = 0;
  const [a, b] = await Promise.all([askRealName(video(1), SCRAMBLED, log), askRealName(video(1), SCRAMBLED, log)]);
  assert.deepEqual([a, b], [REAL, REAL]);
  assert.equal(await askRealName(video(1), SCRAMBLED, log), REAL);
  assert.equal(asked.length, 1);
  await noteName(video(1), SCRAMBLED, 1000);
  assert.equal(await realNameOf(video(1), SCRAMBLED, 1000), REAL, 'kept when the size is noted later');
  assert.match(readFileSync(path.join(process.env.LOGS_DIR, 'names.json'), 'utf8'), /"real"/);
});

await test('an episode is asked for by season and number', async () => {
  asked.length = 0;
  await askRealName(video(2, 1, 5), SCRAMBLED, log);
  assert.match(decodeURIComponent(asked[0]), /\/stream\/series\/tt0000002:1:5\.json$/);
});

await test('not listed yet or no answer: a second try, four in a day at most; different releases: none taken', async () => {
  asked.length = 0;
  streams = [];
  assert.equal(await askRealName(video(3), SCRAMBLED, log, { retryMs: 1 }), null);
  assert.equal(asked.length, 2);
  mode = 'down';
  assert.equal(await askRealName(video(3), SCRAMBLED, log, { retryMs: 1 }), null);
  mode = 'ok';
  assert.equal(await askRealName(video(3), SCRAMBLED, log, { retryMs: 1 }), null);
  assert.equal(asked.length, 4);
  asked.length = 0;
  streams = [[SCRAMBLED, REAL], [SCRAMBLED, 'Mock.Film.1999.DVDRip-OLD']];
  assert.equal(await askRealName(video(4), SCRAMBLED, log), null);
  streams = [[SCRAMBLED, 'Show.S01E03.1080p.NF.WEB-DL-GRP'], [SCRAMBLED, 'Show.S01E03.1080p.AMZN.WEB-DL-GRP']];
  assert.equal(await askRealName(video(6), SCRAMBLED, log), null, 'two services can be timed differently');
  streams = [[SCRAMBLED, 'another8f7e6d5c4b3a2']];
  assert.equal(await askRealName(video(5), SCRAMBLED, log, { retryMs: 1 }), null, 'a scrambled release name is no use');
});

const m = mockSubs();
m.releases.set('A', 'Mock.Film.1999.DVDRip-OLD').set('B', 'Mock.Film.1999.Extended.Cut.BluRay.REMUX-GRP');
const addon = buildAddon(() => {});
const mocked = globalThis.fetch;
await test('a title never opened before gets the subtitle of the right version, and no "guess" label', async () => {
  m.titles.set(11, ['A', 'B']);
  streams = [[SCRAMBLED, REAL]];
  const play = () => requestContext.run({ baseUrl: 'https://s.test' }, () => addon.get('subtitles', 'movie', imdb(11), { filename: SCRAMBLED, videoSize: 1000 }));
  const { subtitles } = await play();
  assert.match(readFileSync(path.join(process.env.RESULTS_DIR, `${jobs.jobKey(video(11), SCRAMBLED)}.srt`), 'utf8'), /乙/);
  assert.ok(subtitles.every((s) => !/guess/.test(s.label)), JSON.stringify(subtitles.map((s) => s.label)));
});

await test('settings page: a link is tested, saved, and never shown or logged', async () => {
  const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const { port } = srv.address();
  const out = [];
  const realLog = console.log;
  console.log = (...a) => out.push(a.join(' '));
  const post = (p, body, headers = { 'sec-fetch-site': 'same-origin' }) => new Promise((resolve, reject) => {
    const data = new URLSearchParams(body).toString();
    const req = request({ host: '127.0.0.1', port, method: 'POST', path: `/tok${p}`, headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(data), ...headers } }, (res) => { res.resume(); res.on('end', () => resolve([res.statusCode, res.headers.location])); });
    req.on('error', reject);
    req.end(data);
  });
  try {
    config.aiostreamsUrl = '';
    assert.deepEqual(await post('/settings/link', { key: 'aiostreamsUrl', value: LINK }, { 'sec-fetch-site': 'cross-site' }), [403, undefined]);
    assert.deepEqual(await post('/settings/link', { key: 'aiostreamsUrl', value: LINK.replace('private-pass', 'wrong') }), [303, '../settings?link=bad']);
    assert.equal(config.aiostreamsUrl, '');
    assert.deepEqual(await post('/settings/link', { key: 'aiostreamsUrl', value: LINK }), [303, '../settings?link=ok']);
    assert.equal(config.aiostreamsUrl, LINK);
    const page = await (await fetch(`http://127.0.0.1:${port}/tok/settings?link=ok`)).text();
    assert.match(page, /Real names from AIOStreams: on/);
    assert.ok(!page.includes('private-'));
    assert.deepEqual(await post('/settings', { key: 'aiostreamsUrl', value: 'https://x.test/a/manifest.json' }), [400, undefined], 'only through the tested form');
    await post('/settings', { key: 'aiostreamsUrl', value: 'off' });
    assert.equal(config.aiostreamsUrl, '');
  } finally {
    console.log = realLog;
    srv.close();
  }
  assert.ok(![...out, ...lines].join('\n').includes('private-'));
  assert.equal(await testLink('https://127.0.0.1:1/a/manifest.json'), false);
});

globalThis.fetch = mocked;
m.restore();
aio.close();
console.log(`\n${passed} aiostreams checks passed`);
process.exit(0);
