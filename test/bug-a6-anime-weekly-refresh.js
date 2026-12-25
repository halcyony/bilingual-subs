// The Kitsu/MAL -> IMDb list is read again after a week. That refresh must not
// make a viewer's request wait for the download: with GitHub slow, the first
// anime request after the week waited the whole HTTP timeout (20 s on the
// server) before the add-on could answer, past the player's deadline, although
// the list already in memory was still good. Stubbed fetch, temp folders.
// Run: node test/bug-a6-anime-weekly-refresh.js
import assert from 'node:assert/strict';
import { mkdtempSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-a6-anime-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
process.env.HTTP_TIMEOUT_MS = '1500';

const WEEK = 7 * 24 * 60 * 60 * 1000;
// The week-long timer is kept aside, to be fired by hand.
const weekly = [];
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => {
  if (ms === WEEK) {
    weekly.push(fn);
    return { unref() {}, ref() {} };
  }
  return realSetTimeout(fn, ms, ...args);
};

const list = JSON.stringify([{ kitsu_id: 1, imdb_id: 'tt0000009', type: 'TV', season: { tvdb: 2 } }]);
let slow = false;
globalThis.fetch = async (url, opts = {}) => {
  if (!slow) return new Response(list);
  // GitHub hangs: only the timeout ends it.
  return new Promise((_, reject) => opts.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
};

const { resolveAnimeId } = await import('../src/anime.js');
assert.deepEqual(await resolveAnimeId('kitsu:1:3'), { imdbId: 'tt0000009', season: 2, episode: 3 });
assert.equal(weekly.length, 1, 'the weekly refresh is set');

// A week later: the saved copy is a week old and GitHub is slow.
const t = new Date(Date.now() - WEEK - 60000);
utimesSync(path.join(process.env.CACHE_DIR, 'anime-list-full.json'), t, t);
slow = true;
weekly[0]();
const started = Date.now();
const got = await resolveAnimeId('kitsu:1:4');
const took = Date.now() - started;
assert.deepEqual(got, { imdbId: 'tt0000009', season: 2, episode: 4 });
assert.ok(took < 500, `the request waited ${took} ms for the weekly download`);
console.log('ok - the weekly refresh of the anime list does not hold up a request');
process.exit(0);
