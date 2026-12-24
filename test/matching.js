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

const { episodeOf, episodeTitleOf, episodeTitlesMatch, nextEpisodeFilename, pickEpisodeFiles } = await import('../src/episode.js');
const { classify } = await import('../src/detect.js');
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

// ---- 2. words that are not an episode title --------------------------------
await test('language, release and service words are not a title', () => {
  for (const name of [
    'Show.S01E03.KOREAN.1080p.NF.WEB-DL.DDP5.1.H.264-GRP',
    'Dark.S01E01.GERMAN.1080p.WEB.x264-GRP',
    'Dark.S01E01.German.DL.1080p.WEB.x264-GRP',
    'Show.S01E03.JPN.ENG.720p.WEB-GRP',
    'Show.S01E03.Netflix.1080p.WEB-GRP',
    'Show.S01E03.FRENCH',
  ]) assert.equal(episodeTitleOf(name), null, name);
  assert.equal(episodeTitleOf('Show.S01E03.The.German.1080p.WEB-GRP'), 'the german', 'other words with it: a title');
  assert.equal(episodeTitleOf('Show.S01E03.French.Kiss.1080p.WEB-GRP'), 'french kiss');
});

await test('"Episode N" says nothing, on either side', () => {
  for (const name of ['Show.S01E03.Episode.3.1080p.WEB-GRP', 'Show.S01E03.Episode.#1.3.720p', 'One.Piece.S23E10.Episode.1165.1080p']) {
    assert.equal(episodeTitleOf(name), null, name);
  }
  for (const title of ['Episode 3', 'Episode #1.3', 'Show: Episode #1.3']) assert.equal(episodeTitlesMatch('the reckoning', title, ['Show']), null, title);
  assert.equal(episodeTitlesMatch('Episode 3', 'The Reckoning'), null);
  assert.equal(episodeTitlesMatch('the reckoning', 'The Ambush'), false);
  assert.equal(episodeTitleOf('Show.S01E03.The.Lost.Episode.1080p'), 'the lost episode');
});

await test('next episode: guessed past language words, never past "Episode N"', () => {
  const from = { season: 1, episode: 3 };
  const to = { season: 1, episode: 4 };
  assert.equal(nextEpisodeFilename('Show.S01E03.KOREAN.1080p-GRP.mkv', from, to), 'Show.S01E04.KOREAN.1080p-GRP.mkv');
  assert.equal(nextEpisodeFilename('Show.S01E03.Episode.3.1080p-GRP.mkv', from, to), null);
});

// ---- 3. ranges ------------------------------------------------------------
await test('a second number ends a range only when written and higher', () => {
  const eps = (n) => episodeOf(n)?.episodes;
  assert.deepEqual(eps('Show.S01E03 - 720p.srt'), [3, 3]);
  assert.deepEqual(eps('Show.S01E03-1080i.srt'), [3, 3]);
  assert.deepEqual(eps('Show.S01E03.720p.srt'), [3, 3]);
  assert.deepEqual(eps('Show.S01E12 - 7 Days.srt'), [12, 12]);
  assert.deepEqual(eps('Show - S01E03 - 12 Monkeys.srt'), [3, 3]);
  assert.deepEqual(eps('Show.S01E12-07.srt'), [12, 12], 'lower: not a range');
  assert.deepEqual(eps('Show.S01E03-2019.srt'), [3, 3], 'a year');
  for (const n of ['Show.S01E05-E06.srt', 'Show.S01E05E06.srt', 'Show.S01E05-06.srt', 'Show.S01E05-06.ita.srt']) assert.deepEqual(eps(n), [5, 6], n);
  assert.deepEqual(eps('House.S01E01-22.DVDRip.eng'), [1, 22]);
  assert.equal(episodeTitleOf('Show.S01E12 - 7 Days.1080p'), '7 days');
  assert.equal(episodeTitleOf('Show.S01E03 - 12 Monkeys.720p'), '12 monkeys');
  assert.equal(episodeTitleOf('Show.S01E05-E06.Pilot.720p'), 'pilot');
  assert.equal(episodeTitleOf('Show.S01E05E06.720p'), null);
  for (const n of ['Show.S01E05.E06.720p', 'Show.S01E05 - E06.720p']) assert.equal(episodeTitleOf(n), null, `${n}: "E06" is no title`);
});

// ---- 4. "en" means English -------------------------------------------------
const cues = (lines, n = 60) => Array.from({ length: n }, (_, i) => ({ start: i * 3000, end: i * 3000 + 2000, text: lines[i % lines.length] }));
const zh = ['你好，我们走吧。', '这个地方真的很安静。', '他说他会回来的。', '希望是一件好事。', '我们在监狱里过了很多年。'];
const en = ['Where were you last night?', 'I was at the station with her.', 'We need to leave before they find us.', 'That is not what I meant.', 'Give me a minute, please.'];
const french = ["Je ne sais pas ce que tu veux dire.", 'Il faut partir maintenant.', "C'est une bonne idée, mais pas pour moi.", 'Nous avons tout perdu hier soir.', 'Tu peux me donner un peu de temps ?'];
const german = ['Ich weiß nicht, was du meinst.', 'Wir müssen jetzt gehen.', 'Das ist eine gute Idee, aber nicht für mich.', 'Wir haben gestern alles verloren.', 'Kannst du mir etwas Zeit geben?'];
const vietnamese = ['Tôi không biết anh muốn nói gì.', 'Chúng ta phải đi ngay bây giờ.', 'Đó là một ý hay, nhưng không phải cho tôi.', 'Hôm qua chúng tôi đã mất tất cả.', 'Cho tôi thêm một chút thời gian.'];
const under = (other) => zh.map((z, i) => `${z}\n${other[i]}`);

await test('another language in Latin letters is not the English line', () => {
  assert.equal(classify(cues(en)).lang, 'en');
  assert.equal(classify(cues(under(en))).lang, 'bilingual');
  for (const [name, lines] of Object.entries({ french, german, vietnamese })) {
    assert.equal(classify(cues(lines)).lang, 'other', name);
    assert.equal(classify(cues(under(lines))).lang, 'zh', `Chinese over ${name}: only its Chinese counts`);
  }
});

console.log(`\n${passed} passed`);
