// The same subtitle source through a season (src/season.js): whole searches
// against a stubbed fetch(), then the rules one by one. No network or keys.
// Run: node test/season.js
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { toSrt } from '../src/subtitle.js';

Object.assign(process.env, {
  OPENSUBTITLES_API_KEY: 'test', OPENSUBTITLES_USERNAME: '', OPENSUBTITLES_PASSWORD: '',
  SUBDL_API_KEY: '', ASSRT_TOKEN: '', WYZIE_API_KEY: '', SUBSOURCE_API_KEY: '', ZHSUB_URL: '',
  DEEPL_API_KEY: '', ANTHROPIC_API_KEY: '', NOTIFY_URL: '', SAME_SOURCE: '',
  CACHE_DIR: '', PREFETCH_NEXT_EPISODE: 'false',
  RESULTS_DIR: mkdtempSync(path.join(tmpdir(), 'bisubs-results-')),
  LOGS_DIR: mkdtempSync(path.join(tmpdir(), 'bisubs-logs-')),
});
const LOGS = process.env.LOGS_DIR;

// The Chinese lines are the other mock test's.
const zh = ['你好，我们走吧。', '这个地方真的很安静。', '他说他会回来的。', '希望是一件好事。', '我们在监狱里过了很多年。'];
const en = ['Hello, let us go.', 'This place is really quiet.', 'He said he would come back.', 'Hope is a good thing.', 'We spent many years in prison.'];
const make = (lines, n) => {
  let t = 5000;
  return Array.from({ length: n }, (_, i) => {
    const start = t;
    const dur = 1200 + ((i * 7919) % 2500);
    t += dur + 300 + ((i * 104729) % 4000);
    return { start, end: start + dur, text: lines[i % lines.length] };
  });
};

// Per episode, the Chinese files OpenSubtitles has: [tag, cues, downloads].
let chineseFiles = {};
const json = (o) => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  if (u.host === 'v3-cinemeta.strem.io') return json({ meta: { name: 'House', releaseInfo: '2004', country: 'United States' } });
  if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/subtitles')) {
    const ep = Number(u.searchParams.get('episode_number'));
    const entry = (language, id, release, downloads) => ({ attributes: { subtitle_id: id, language, download_count: downloads, release, files: [{ file_id: id, file_name: `${release}.srt` }] } });
    if (u.searchParams.get('languages') === 'en') return json({ data: [entry('en', `en-${ep}`, `House.S01E0${ep}.1080p.WEB-DL-GRP`, 100)] });
    return json({ data: (chineseFiles[ep] || []).map(([tag, n, downloads]) => entry('zh-cn', `${tag}-${ep}-${n}`, `[${tag}] House.S01E0${ep}`, downloads)) });
  }
  if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/download')) return json({ link: `https://dl.example/${JSON.parse(opts.body).file_id}` });
  if (u.host === 'dl.example') {
    const [tag, , n] = u.pathname.slice(1).split('-');
    // Each file's text differs, so no two are the same content.
    return new Response(toSrt(make(tag === 'en' ? en : zh.map((l) => `${l}${tag}`), Number(n) || 300)));
  }
  throw new Error(`unexpected request: ${u.host}${u.pathname}`);
};

const { ensure, reportBad, rebuildsSettled } = await import('../src/jobs.js');
const { seasonPreference, noteEpisode, sourceOf, sameSource, MARGIN } = await import('../src/season.js');
const { config } = await import('../src/config.js');
const { OPTIONS } = await import('../src/settings.js');

const show = (episode, imdbId = 'tt0412142') => ({ imdbId, season: 1, episode });
let logged = [];
const log = (l) => logged.push(l);
const get = async (video) => {
  logged = [];
  const r = await ensure(video, null, log);
  assert.ok(r.ok, r.error);
  const metas = readdirSync(process.env.RESULTS_DIR).filter((f) => f.endsWith('.meta.json'))
    .map((f) => JSON.parse(readFileSync(path.join(process.env.RESULTS_DIR, f), 'utf8')));
  return metas.find((m) => m.video === `${video.imdbId}:${video.season}:${video.episode}`).zh;
};
const decided = () => logged.some((l) => l.includes('season preference:'));
const records = () => JSON.parse(readFileSync(path.join(LOGS, 'seasons.json'), 'utf8'));

// Episode 1 has only AAA's file.
chineseFiles = { 1: [['AAA', 300, 5]] };
assert.equal(await get(show(1)), 'opensubtitles:AAA-1-300');
assert.equal(records()['tt0412142:1'][0].tags[0], 'aaa');

// Episode 2: BBB's is as good and more popular. AAA's is preferred.
chineseFiles[2] = [['BBB', 300, 50], ['AAA', 299, 5]];
assert.equal(await get(show(2)), 'opensubtitles:AAA-2-299');
assert.ok(decided(), logged.join('\n'));

// Episode 3: AAA's has far fewer lines. The better one wins.
chineseFiles[3] = [['BBB', 300, 50], ['AAA', 200, 5]];
assert.equal(await get(show(3)), 'opensubtitles:BBB-3-300');
assert.ok(!decided());

// AAA's is fifth in line, so not among the first aligned: it is aligned too.
chineseFiles[4] = [['C1', 300, 90], ['C2', 300, 80], ['C3', 300, 70], ['C4', 300, 60], ['AAA', 300, 1]];
config.maxOpenSubtitlesDownloads = 5;
// (Episode 3 used BBB, which is not among them, so episode 2's AAA leads.)
assert.equal(await get(show(4)), 'opensubtitles:AAA-4-300');

// Switched off, nothing is preferred.
config.sameSource = false;
chineseFiles[5] = [['BBB', 300, 50], ['AAA', 300, 5]];
assert.equal(await get(show(5)), 'opensubtitles:BBB-5-300');
config.sameSource = true;
assert.ok(OPTIONS.some((o) => o.key === 'sameSource' && o.kind === 'bool'));

// A film is neither noted nor preferred.
await noteEpisode({ imdbId: 'tt0111161', season: null, episode: null }, { id: 'x', provider: 'opensubtitles', releases: [] });
assert.ok(!Object.keys(records()).some((k) => k.startsWith('tt0111161')));

// Reports, through the status page's own function. A show of its own.
const other = 'tt0903747';
chineseFiles = { 1: [['AAA', 300, 5]], 2: [['AAA', 300, 5]] };
const first = await get(show(1, other));
const second = await get(show(2, other));
chineseFiles[3] = [['BBB', 300, 50], ['AAA', 300, 5]];
// One report: episode 2 passes nothing on, episode 1 still does.
await reportBad(show(2, other), null, second, log);
await rebuildsSettled();
const afterOne = await seasonPreference(show(3, other));
const cand = (id, tag, extra = {}) => ({ id, hash: id, provider: 'opensubtitles', fileName: `[${tag}] x.srt`, releases: [], score: 700, script: 'simplified', release: { score: 0 }, aligned: true, ...extra });
const pair = () => [cand('b', 'BBB'), cand('a', 'AAA')];
assert.equal(afterOne.prefer(pair())[0].id, 'a');
// Reported on two episodes: the source is no longer preferred.
await reportBad(show(1, other), null, first, log);
await rebuildsSettled();
assert.equal((await seasonPreference(show(3, other))).prefer(pair())[0].id, 'b');
assert.equal(await get(show(3, other)), 'opensubtitles:BBB-3-300');
assert.ok(!decided());
// Also from an episode that has no report itself.
await noteEpisode(show(4, other), cand('a4', 'AAA'));
assert.equal((await seasonPreference(show(5, other))).prefer([cand('c', 'CCC'), cand('a', 'AAA')])[0].id, 'c');

// One report only, and no other episode: nothing is passed on.
const third = 'tt0944947';
await noteEpisode(show(1, third), cand('a1', 'AAA'));
writeFileSync(path.join(LOGS, 'verdicts.json'), JSON.stringify({ [`${third}:1:1`]: [{ id: 'a1', hash: 'a1', at: Date.now() }] }));
assert.equal((await seasonPreference(show(2, third))).prefer(pair())[0].id, 'b');
writeFileSync(path.join(LOGS, 'verdicts.json'), '{}');

// What the preference may not do, however close the scores.
const pref = await seasonPreference(show(2, third));
const winner = (best, mine) => pref.prefer([cand('b', 'BBB', best), cand('a', 'AAA', mine)])[0].id;
const timing = (kind, fixed) => ({ alignment: { timing: { kind, fixed } } });
assert.equal(winner({}, {}), 'a');
assert.equal(winner({}, { score: 700 - MARGIN }), 'a');
assert.equal(winner({}, { score: 700 - MARGIN - 1 }), 'b');
assert.equal(winner({ release: { score: 0.3 } }, { release: { score: 0.25 } }), 'b');
assert.equal(winner({ release: { score: 1, hashMatch: true } }, { release: { score: 1 } }), 'b');
assert.equal(winner({}, { ai: 'ai' }), 'b');
assert.equal(winner(timing('in-sync'), timing('offset')), 'b');
assert.equal(winner(timing('offset'), timing('drift', true)), 'b');
assert.equal(winner(timing('offset'), timing('in-sync')), 'a');
assert.equal(winner({}, { script: 'traditional' }), 'b');
assert.equal(winner({}, { aligned: false }), 'b');

// What counts as the same source.
const src = (provider, fileName, extra = {}) => sourceOf({ provider, fileName, releases: [], ...extra });
const web = src('subdl', 'Show.S01E01.1080p.WEB-DL-NTb.chs.srt');
assert.deepEqual(web.groups, ['ntb']);
assert.ok(sameSource(web, src('subdl', 'Show.S01E02.1080p.WEB-DL-NTb.zh-cn.srt')));
assert.ok(!sameSource(web, src('assrt', 'Show.S01E02.1080p.WEB-DL-NTb.srt')), 'another site');
assert.ok(!sameSource(src('subdl', 'Show.S01E01.chs.srt'), src('subdl', 'Show.S01E02.chs.srt')), 'the site alone');
assert.deepEqual(src('zhsubtitle', 'Show 1080p [Chs Zimuku].srt').tags, []);
assert.ok(sameSource(src('subdl', '[AAA] one.srt'), src('assrt', '[AAA] two.srt')), 'translator tag across sites');
assert.ok(!sameSource(src('subdl', 'a.srt', { uploader: 'u1' }), src('subdl', 'b.srt', { uploader: 'u2' })));
assert.ok(sameSource(src('subdl', 'a.srt', { uploader: 'u1' }), src('subdl', 'b.srt', { uploader: 'u1' })));

// Only the last three episodes are kept, and nothing older than 180 days.
const fourth = 'tt0108778';
writeFileSync(path.join(LOGS, 'seasons.json'), JSON.stringify({ 'tt1:1': [{ episode: 1, id: 'old', provider: 'subdl', tags: ['aaa'], at: Date.now() - 181 * 86400000 }] }));
assert.equal((await seasonPreference(show(2, 'tt1'))).prefer(pair())[0].id, 'b', 'an old record says nothing');
for (let e = 1; e <= 5; e++) {
  await noteEpisode(show(e, fourth), cand(`f${e}`, 'AAA'));
  await new Promise((r) => setTimeout(r, 3));
}
assert.deepEqual(records()[`${fourth}:1`].map((r) => r.episode), [5, 4, 3]);
assert.ok(!records()['tt1:1']);
// An AI file is not noted.
await noteEpisode(show(6, fourth), cand('ai', 'AAA', { ai: 'ai' }));
assert.equal(records()[`${fourth}:1`][0].episode, 5);

console.log('season: all checks passed');
