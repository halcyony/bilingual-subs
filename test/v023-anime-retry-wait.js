// When the anime list can't be downloaded and there is no saved copy, the next
// try is 10 minutes later, not at every request. Stubbed fetch and clock.
// Run: node test/v023-anime-retry-wait.js
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-v023-anime-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');

let calls = 0;
let up = false;
globalThis.fetch = async () => {
  calls++;
  if (!up) return new Response('gone', { status: 404 });
  return new Response(JSON.stringify([{ kitsu_id: 1, imdb_id: 'tt0000009', season: { tvdb: 2 } }]));
};
const realNow = Date.now;
let ahead = 0;
Date.now = () => realNow() + ahead;

const { resolveAnimeId } = await import('../src/anime.js');
const ask = () => resolveAnimeId('kitsu:1:3');
await assert.rejects(ask(), /anime mapping list unavailable/);
assert.equal(calls, 1);
await assert.rejects(ask(), /anime mapping list unavailable/);
ahead = 9 * 60 * 1000;
await assert.rejects(ask(), /anime mapping list unavailable/);
assert.equal(calls, 1, 'no new download within 10 minutes');

up = true;
ahead = 10 * 60 * 1000 + 1000;
assert.deepEqual(await ask(), { imdbId: 'tt0000009', season: 2, episode: 3 });
assert.equal(calls, 2);
console.log('ok - a failed list download is not tried again for 10 minutes');
process.exit(0);
