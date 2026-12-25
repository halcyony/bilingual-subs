// Scrambled file names borrow the real release name of the same title when the
// sizes fit (src/names.js). Run: node test/names.js
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-names-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
process.env.PREFETCH_NEXT_EPISODE = 'false';
process.env.ANSWER_WAIT_MS = '8000';
process.env.ZHSUB_URL = '';
for (const k of ['OPENSUBTITLES_API_KEY', 'SUBDL_API_KEY', 'ASSRT_TOKEN', 'DEEPL_API_KEY', 'ANTHROPIC_API_KEY', 'WYZIE_API_KEY', 'SUBSOURCE_API_KEY']) process.env[k] = '';
mkdirSync(process.env.RESULTS_DIR, { recursive: true });

const { isScrambled, noteName, realNameOf, tellsVersion } = await import('../src/names.js');
const { mockSubs } = await import('./mock-subs.js');
const jobs = await import('../src/jobs.js');
const { buildAddon, requestContext } = await import('../src/addon.js');

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};
const imdb = (n) => `tt${String(n).padStart(7, '0')}`;
const video = (n) => ({ imdbId: imdb(n), season: null, episode: null });
// The names and sizes of the case this is for (The Legend, 23 Dec 2026).
const REAL = 'The.Legend.1993.Extended.Cut.UHD.BluRay.2160p.FLAC.2.0.DV.HEVC.REMUX-FraMeSToR';
const REAL_SIZE = 75851817000;
const SCRAMBLED = 'GF5SciVAxYMFuCMoVKRsU7UiOPfnWswq.mkv';
const SIZE = 72063858582;

await test('scrambled: one long run of letters and digits; release names and short names are not', () => {
  for (const n of [SCRAMBLED, 'a3f09bc2d47e11f0.mkv', '0760424bae9d9e0afc932320567f0519']) assert.equal(isScrambled(n), true, n);
  for (const n of [REAL, 'House.S01E06.720p.mkv', 'The Legend 1993.mkv', 'movie.mkv', '', null]) assert.equal(isScrambled(n), false, String(n));
});

await test('the real name of the same title is used when the sizes fit', async () => {
  await noteName(video(1), REAL, REAL_SIZE);
  assert.equal(await realNameOf(video(1), SCRAMBLED, SIZE), REAL);
  assert.equal(await realNameOf(video(1), SCRAMBLED), null, 'no size known');
  await noteName(video(1), SCRAMBLED, SIZE);
  assert.equal(await realNameOf(video(1), SCRAMBLED), REAL, 'the size it was listed with (a subtitle link carries no size)');
  assert.equal(await realNameOf(video(2), SCRAMBLED, SIZE), null, 'another title');
  assert.equal(await realNameOf(video(1), 'Other.1993.1080p.BluRay-X.mkv', SIZE), null, 'a real name is never replaced');
});

await test('no real name when the size does not fit, or when fitting names are different releases', async () => {
  for (const size of [REAL_SIZE / 1.1, REAL_SIZE * 1.02]) assert.equal(await realNameOf(video(1), SCRAMBLED, size), null, String(size));
  await noteName(video(3), REAL, 1000);
  await noteName(video(3), 'The.Legend.1993.Extended.Cut.2160p.UHD.BluRay.REMUX-FraMeSToR.mkv', 1010);
  assert.ok(await realNameOf(video(3), SCRAMBLED, 1000), 'the same release written twice');
  await noteName(video(3), 'The.Legend.1993.2160p.UHD.BluRay.REMUX-OTHER.mkv', 1020);
  assert.equal(await realNameOf(video(3), SCRAMBLED, 1000), null);
  assert.equal(await realNameOf(video(3), SCRAMBLED, 1030), null, 'nothing within 0.5% below');
});

await test('kept on disk; a name that says nothing is not kept', async () => {
  await noteName(video(4), 'The Legend.mkv', 5);
  const saved = JSON.parse(readFileSync(path.join(process.env.LOGS_DIR, 'names.json'), 'utf8'));
  assert.deepEqual(Object.keys(saved).sort(), [imdb(1), imdb(3)]);
  const again = await import('../src/names.js?again');
  assert.equal(await again.realNameOf(video(1), SCRAMBLED), REAL);
});

const m = mockSubs();
m.releases.set('A', 'Mock.Film.1999.DVDRip-OLD').set('B', 'Mock.Film.1999.Extended.Cut.BluRay.REMUX-GRP');
const addon = buildAddon(() => {});
const play = (n, filename, videoSize) => requestContext.run({ baseUrl: 'https://s.test' }, () => addon.get('subtitles', 'movie', imdb(n), { filename, videoSize }));
const fileOf = (n, name, ext) => path.join(process.env.RESULTS_DIR, `${jobs.jobKey(video(n), name)}.${ext}`);
const srt = (n, name) => readFileSync(fileOf(n, name, 'srt'), 'utf8');
const GOOD = 'Mock.Film.1999.Extended.Cut.1080p.BluRay.REMUX-GRP.mkv';

await test('played under its real name first, a scrambled copy gets the same subtitle', async () => {
  m.titles.set(11, ['A', 'B']);
  await play(11, GOOD, 1050000);
  assert.match(srt(11, GOOD), /乙/);
  await play(11, SCRAMBLED, 1000000);
  assert.match(srt(11, SCRAMBLED), /乙/);
  assert.equal(JSON.parse(readFileSync(fileOf(11, SCRAMBLED, 'meta.json'), 'utf8')).matchedAs, GOOD);
});

await test('played scrambled first, it is matched again once the real name is known, and only once', async () => {
  m.titles.set(12, ['A', 'B']);
  await play(12, SCRAMBLED, 1000000);
  assert.match(srt(12, SCRAMBLED), /甲/, 'a guess: the most downloaded');
  assert.equal(await jobs.refreshIfStale(video(12), SCRAMBLED, () => {}), false, 'nothing new known');
  await play(12, GOOD, 1050000);
  assert.equal(await jobs.refreshIfStale(video(12), SCRAMBLED, () => {}), true);
  assert.match(srt(12, SCRAMBLED), /乙/);
  assert.equal(await jobs.refreshIfStale(video(12), SCRAMBLED, () => {}), false);
});

await test('while its search runs, the subtitle of the real name stands in, before a newer one', async () => {
  writeFileSync(fileOf(11, 'Mock.Film.1999.WEB-DL-NEW.mkv', 'srt'), 'newer');
  writeFileSync(fileOf(11, 'Mock.Film.1999.WEB-DL-NEW.mkv', 'meta.json'), JSON.stringify({ video: imdb(11), filename: 'Mock.Film.1999.WEB-DL-NEW.mkv', at: Date.now() + 1000 }));
  assert.equal((await jobs.otherResult(video(11), SCRAMBLED)).filename, GOOD);
});

await test('labels: a name that does not say the version is marked as a guess, until the real name is known', async () => {
  for (const n of ['Film.1999.1080p-GRP.mkv', GOOD, REAL, 'House.S01E06.720p.WEB-DL-GRP.mkv', 'Show.S01E01.NF.mkv']) assert.equal(tellsVersion(n), true, n);
  for (const n of [SCRAMBLED, 'The Legend 1993.mkv', 'S01E01.mkv', 'Spider-Man.mkv', 'WALL-E.mkv']) assert.equal(tellsVersion(n), false, n);
  const answer = async (n, name, size) => (await play(n, name, size)).subtitles;
  m.titles.set(13, ['A', 'B']);
  writeFileSync(fileOf(13, SCRAMBLED, 'srt'), 'main');
  writeFileSync(fileOf(13, SCRAMBLED, 'alt.srt'), 'other');
  writeFileSync(fileOf(13, SCRAMBLED, 'meta.json'), JSON.stringify({ at: Date.now(), degraded: false }));
  const subs = await answer(13, SCRAMBLED, 1000000);
  assert.deepEqual(subs.map((s) => s.label), [
    'Chinese-English (large Chinese, timing not checked, timing is a guess)',
    'Chinese-English (timing not checked, timing is a guess)',
    'Chinese-English (out of sync? other version)',
    'Chinese-English (wrong subtitle? try next)',
  ]);
  assert.ok(subs[2].url.endsWith('/Chinese-English.large.alt.zh.ass'), 'in large Chinese, like the first entry');
  assert.deepEqual((await answer(11, SCRAMBLED, 1000000)).map((s) => s.label), ['Chinese-English (large Chinese, timing not checked)', 'Chinese-English (timing not checked)', 'Chinese-English (wrong subtitle? try next)']);
  assert.ok((await answer(11, GOOD, 1050000)).every((s) => !/guess|other version/.test(s.label)));
});

await test('the other version is served as ASS from its link', async () => {
  const { app } = await import('../bin/server.js');
  const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  writeFileSync(fileOf(13, SCRAMBLED, 'alt.srt'), '1\n00:00:01,000 --> 00:00:02,000\n另一版\nOther\n');
  const res = await fetch(`http://127.0.0.1:${srv.address().port}/sub/${imdb(13)}/${Buffer.from(SCRAMBLED).toString('base64url')}/Chinese-English.large.alt.zh.ass`);
  const text = await res.text();
  srv.close();
  assert.match(text, /\[Script Info\]/);
  assert.match(text, /另一版/);
});

m.restore();
console.log(`\n${passed} names checks passed`);
process.exit(0);
