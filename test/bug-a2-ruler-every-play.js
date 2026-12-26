// A saved result timed on the copy's own subtitle: the copy is looked up again
// for its words at every play, also when there is nothing (left) to read.
// Stand-ins only, no network.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-a2-ruler-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = '';
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
process.env.PREFETCH_NEXT_EPISODE = 'false';
for (const k of ['SUBDL_API_KEY', 'ASSRT_TOKEN', 'DEEPL_API_KEY', 'ANTHROPIC_API_KEY', 'WYZIE_API_KEY', 'SUBSOURCE_API_KEY', 'ZHSUB_URL', 'OPENSUBTITLES_USERNAME', 'OPENSUBTITLES_PASSWORD', 'AIOSTREAMS_URL', 'NOTIFY_URL', 'OPENSUBTITLES_API_KEY']) process.env[k] = '';
globalThis.fetch = async (url) => {
  throw new Error(`unexpected fetch ${url}`);
};

const jobs = await import('../src/jobs.js');
const { videoKey } = await import('../src/episode.js');

const within = (p, ms = 10000) => {
  let timer;
  return Promise.race([p, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`still waiting after ${ms} ms`)), ms); })]).finally(() => clearTimeout(timer));
};

const RELEASE = 'Mock.Film.1999.1080p.BluRay.REMUX-GRP';
const video = { imdbId: 'tt0000001', season: null, episode: null };
const key = jobs.jobKey(video, RELEASE);
mkdirSync(process.env.RESULTS_DIR, { recursive: true });
writeFileSync(path.join(process.env.RESULTS_DIR, `${key}.srt`), '1\n00:00:01,000 --> 00:00:02,000\n你好\n');
writeFileSync(path.join(process.env.RESULTS_DIR, `${key}.meta.json`), JSON.stringify({ at: Date.now(), mode: 'chinese-only', clean: true, degraded: false, video: videoKey(video), filename: RELEASE, timing: { ruler: 'own', ok: true }, text: null, englishFits: true, videoSize: 1234 }));

// The copy has picture subtitles only: its own times, but no words to read.
let searches = 0;
const picture = { n: 3, lang: 'en', kind: 'picture', codec: 'S_HDMV/PGS', events: [{ startMs: 1000, endMs: 2000, clusterPos: 0, relPos: 0 }] };
jobs.useRuler(async () => {
  searches++;
  return { track: picture, tracks: [picture], source: 'own', fps: 24, durationMs: 60_000, file: 'Mock.mkv', copy: { url: 'https://copy.mock/x' } };
});
let requests = 0;
jobs.useReader(() => async () => {
  requests++;
  return Buffer.alloc(0);
}, { nextPlay: 0, paceMs: 0 });

for (let i = 0; i < 3; i++) {
  const r = await jobs.ensure(video, RELEASE, () => {}, {});
  assert.equal(r.ok, true);
  await within(jobs.textSettled());
  await within(jobs.nothingRuns());
}
assert.equal(requests, 0);
assert.ok(searches <= 1, `the copy was looked up ${searches} times for 3 plays`);
console.log('ok - a copy with nothing to read is looked up once, not at every play');
process.exit(0);
