// Which episode a name means, and what counts as which language (v0.19-M1).
// No network or keys; every line of dialogue is made up. Run: node test/matching.js
import assert from 'node:assert/strict';

Object.assign(process.env, { OPENSUBTITLES_API_KEY: 'test', OPENSUBTITLES_USERNAME: '', OPENSUBTITLES_PASSWORD: '', CACHE_DIR: '' });

const asked = []; // "season:episode" of every OpenSubtitles search
globalThis.fetch = async (url) => {
  const u = new URL(url);
  if (!u.pathname.endsWith('/subtitles')) throw new Error(`unexpected ${url}`);
  asked.push(`${u.searchParams.get('season_number')}:${u.searchParams.get('episode_number')}`);
  return new Response(JSON.stringify({ data: [] }), { headers: { 'content-type': 'application/json' } });
};

const { episodeOf, episodeTitleOf, episodeTitlesMatch, nextEpisodeFilename, pickEpisodeFiles } = await import('../src/episode.js');
const { classify, machineTranslationMarker } = await import('../src/detect.js');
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

// ---- 5. anime files --------------------------------------------------------
await test('[NN], 第NN话 and a bare NN at the end are the episode', () => {
  const eps = (n) => episodeOf(n)?.episodes;
  for (const n of ['[Group][Show][07][1080p].ass', '[Group] Show [07v2].ass', '[Group] Show [720][07].ass', 'Show 第07话.ass', 'Show 第07話.srt', 'Show 第7回.srt', 'Show 第七集.srt', 'Show 07.ass', 'Show.07.srt', '07.ass', 'pack/07.ass', 'Show S2 07.ass']) {
    assert.deepEqual(eps(n), [7, 7], n);
  }
  assert.deepEqual(episodeOf('Show 第2季 第07话.ass'), { season: 2, episodes: [7, 7] });
  for (const n of ['Show [1080].srt', 'Show [720].srt', 'Show [2019].srt', 'Show.1080p.DDP5.1.srt', 'Show Season 02.zip', 'Show 01-12.zip', 'Show 01~12.zip', 'Show.2024.03.15.srt', '1234567.srt', 'Show.H.264.srt']) {
    assert.equal(episodeOf(n), null, n);
  }
  assert.deepEqual(picked(names(['[G][Show][06].ass', '[G][Show][07].ass']), 1, 7), ['[G][Show][07].ass']);
});

// Japanese under the Chinese (made-up lines).
const ja = ['こんにちは、行きましょう。', 'ここは本当に静かですね。', '彼は帰ると言いました。', '希望はいいものです。', '長い年月を過ごしました。'];

await test('Chinese with Japanese under it: the Japanese is left out', () => {
  const two = cues(under(ja));
  assert.equal(classify(two).lang, 'zh');
  assert.equal(two.length, 60);
  assert.deepEqual(two.slice(0, 5).map((c) => c.text), zh);
  const withKanaCue = [...cues(under(ja)), { start: 200000, end: 201000, text: ja[0] }];
  assert.equal(classify(withKanaCue).lang, 'zh');
  assert.equal(withKanaCue.length, 60, 'a cue of Japanese only is removed');
  const japanese = cues(ja);
  assert.equal(classify(japanese).lang, 'other');
  assert.deepEqual(japanese.map((c) => c.text), cues(ja).map((c) => c.text), 'a Japanese file is left as it is');
  const overEnglish = cues(ja.map((j, i) => `${j}\n${en[i]}`));
  assert.equal(classify(overEnglish).lang, 'other');
  assert.ok(overEnglish[0].text.includes(ja[0]));
});

await test('a Chinese file full of ・ in foreign names is Chinese', () => {
  const names = Array.from({ length: 60 }, (_, i) => ({ start: i * 3000, end: i * 3000 + 2000, text: ['你好・我们走吧', '他・说他会回来的', '这个地方・真的很安静'][i % 3] }));
  assert.equal(classify(names).lang, 'zh');
  assert.equal(names.length, 60);
});

// ---- 1, through the download step ------------------------------------------
await test('a season pack gives the episode asked for, not the one at the running total', async () => {
  const { downloadAndAnalyse } = await import('../src/pipeline.js');
  const srt = (n) => Array.from({ length: 40 }, (_, i) => `${i + 1}\n00:${String(i).padStart(2, '0')}:01,000 --> 00:${String(i).padStart(2, '0')}:03,000\nThis is what they said in the number ${n} one, line ${i}.\n`).join('\n');
  const pack = (count) => ({
    id: `mock:pack-${count}`, provider: 'mock', labelLang: 'en', side: 'en', flags: {}, releases: [], downloads: 0,
    download: async () => Array.from({ length: count }, (_, i) => ({ name: `EP${String(i + 1).padStart(2, '0')}.srt`, data: Buffer.from(srt(i + 1)) })),
  });
  const pick = async (count, ctx) => (await downloadAndAnalyse(pack(count), { release: null, trouble: [], log: () => {}, ...ctx })).map((c) => c.fileName);
  const s02e01 = { video: { imdbId: 'tt0903747', season: 2, episode: 1 }, absolute: 8 };
  // Season 1 has 7 episodes and season 2 has 13: a pack of 13 is numbered within its season.
  assert.deepEqual(await pick(13, { ...s02e01, seasonCount: 13 }), ['EP01.srt']);
  // A pack of the whole show, numbered on, goes past the season's own count.
  assert.deepEqual(await pick(20, { ...s02e01, seasonCount: 13 }), ['EP08.srt']);
  // Season length not known: as before.
  assert.deepEqual(await pick(13, s02e01), ['EP08.srt']);
});

// ---- 6. "not machine-translated" -------------------------------------------
await test('a denial is not a machine-translation marker', () => {
  for (const meta of ['非机翻', '非機翻', '不是机翻', '拒绝机翻', '拒絕機翻', '无机翻', '無機翻', '非 AI翻译', 'Not machine translated', 'no machine translation', 'non-AI translated', '人工翻译，非机器翻译']) {
    assert.equal(machineTranslationMarker(meta, []), null, meta);
    assert.equal(machineTranslationMarker('', [{ text: meta }]), null, meta);
  }
  for (const meta of ['机翻', 'machine translated', '纯机翻', 'Casino machine translation', '非官方机翻', '非机翻？其实是机翻']) {
    assert.ok(machineTranslationMarker(meta, []), meta);
  }
  assert.ok(machineTranslationMarker('非机翻', [{ text: '本字幕由AI翻译' }]), 'a real marker elsewhere still counts');
});

console.log(`\n${passed} passed`);
