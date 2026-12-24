// Which episode a name means, and what counts as which language (v0.19-M1).
// No network or keys; every line of dialogue is made up. Run: node test/matching.js
import assert from 'node:assert/strict';

Object.assign(process.env, { OPENSUBTITLES_API_KEY: 'test', OPENSUBTITLES_USERNAME: '', OPENSUBTITLES_PASSWORD: '' });

const asked = []; // "season:episode" of every OpenSubtitles search
globalThis.fetch = async (url) => {
  const u = new URL(url);
  if (!u.pathname.endsWith('/subtitles')) throw new Error(`unexpected ${url}`);
  asked.push(`${u.searchParams.get('season_number')}:${u.searchParams.get('episode_number')}`);
  return new Response(JSON.stringify({ data: [] }), { headers: { 'content-type': 'application/json' } });
};

const { pickEpisodeFiles } = await import('../src/episode.js');
const { search } = await import('../src/providers/opensubtitles.js');

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok ${passed} - ${name}`);
};

// ---- 1. running totals -----------------------------------------------------
const searched = async (counts, season, episode) => {
  asked.length = 0;
  await search({ imdbId: 'tt0903747', season, episode, meta: Promise.resolve({ seasonEpisodeCounts: counts }) }, () => {});
  return [...new Set(asked)].sort();
};

await test('the running total is searched only when the season has no such episode', async () => {
  const bb = { 1: 7, 2: 13 };
  assert.deepEqual(await searched(bb, 2, 1), ['2:1'], 'S02E08 is a real, other episode');
  assert.deepEqual(await searched(bb, 2, 6), ['2:6'], 'total 13 is still inside the season');
  assert.deepEqual(await searched(bb, 2, 7), ['2:14', '2:7'], 'no episode 14 in the season');
  assert.deepEqual(await searched({ 1: 24, 2: 24 }, 2, 2), ['2:2', '2:26'], 'The Apothecary Diaries');
  assert.deepEqual(await searched({ 1: 24 }, 2, 2), ['2:2', '2:26'], 'season length unknown: as before');
});

const names = (list) => list.map((name) => ({ name }));
const picked = (...args) => pickEpisodeFiles(...args).map((f) => f.name);
const bare = (n) => names(Array.from({ length: n }, (_, i) => `Show - ${String(i + 1).padStart(2, '0')}.srt`));

await test('a pack uses the running total only when it numbers past this season', () => {
  assert.deepEqual(picked(bare(13), 2, 1, 8, 13), ['Show - 01.srt'], 'a season 2 pack: 08 is another episode');
  assert.deepEqual(picked(bare(20), 2, 1, 8, 13), ['Show - 08.srt'], 'a whole-show pack');
  assert.deepEqual(picked(names(['Show - 26.srt']), 2, 2, 26, 24), ['Show - 26.srt']);
  assert.deepEqual(picked(names(['One.Piece.S01E1165.srt']), 23, 10, 1165, 20), ['One.Piece.S01E1165.srt']);
  assert.deepEqual(picked(bare(13), 2, 1, 8), ['Show - 08.srt'], 'season length not given: as before');
});

console.log(`\n${passed} passed`);
