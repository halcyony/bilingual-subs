// TV episodes: Stremio ids look like "tt0412142:1:6" (IMDb id, season, episode).

// The Cinema add-on's YouTube dramas: "huayu-t1358:1:4" (show, season, episode;
// the show part may be a name). The show id is kept as `imdbId`, so keys, saved
// results and logs work as they are; src/youtube.js makes their subtitles.
export const YOUTUBE_ID = /^huayu-[a-z0-9-]+$/;
export const isYouTube = (v) => YOUTUBE_ID.test(v.imdbId);

export function parseVideoId(id) {
  const [imdbId, s, e] = String(id).split(':');
  if (YOUTUBE_ID.test(imdbId)) {
    // Episodes only; the ids become file and link names, so nothing else passes.
    if (String(id).split(':').length !== 3 || !/^\d+$/.test(s) || !/^\d+$/.test(e)) return null;
    return { imdbId, season: Number(s), episode: Number(e) };
  }
  if (!/^tt\d+$/.test(imdbId)) return null;
  if (s === undefined) return { imdbId, season: null, episode: null };
  const season = Number.parseInt(s, 10);
  const episode = Number.parseInt(e, 10);
  if (!Number.isFinite(season) || !Number.isFinite(episode)) return null;
  return { imdbId, season, episode };
}

export const isEpisode = (v) => v.season != null && v.episode != null;
export const videoKey = (v) => (isEpisode(v) ? `${v.imdbId}:${v.season}:${v.episode}` : v.imdbId);
export const videoLabel = (v) => (isEpisode(v) ? `${v.imdbId} S${String(v.season).padStart(2, '0')}E${String(v.episode).padStart(2, '0')}` : v.imdbId);

const ZH_NUM = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
function zhNumber(s) {
  if (/^\d+$/.test(s)) return Number(s);
  // 十, 十二, 二十, 二十三 (enough for episode numbers)
  const m = s.match(/^([一二三四五六七八九])?十([一二三四五六七八九])?$/);
  if (m) return (m[1] ? ZH_NUM[m[1]] : 1) * 10 + (m[2] ? ZH_NUM[m[2]] : 0);
  return ZH_NUM[s] ?? NaN;
}

// A four-digit number that looks like a year (19xx, 20xx) is not an episode.
const notYear = (d) => d.length < 4 || !/^(19|20)/.test(d);

const RESOLUTIONS = new Set([360, 480, 540, 576, 720, 1080, 2160]);

// What episode(s) a subtitle file name refers to:
//   { season, episodes: [from, to] } or null when the name carries no marker.
// Up to four digits: long-running anime are numbered past 999 (One Piece 1165).
export function episodeOf(name) {
  const e = episodeInName(name);
  if (!e || e.season != null) return e;
  // "Season 2/03.srt", "S02/03.srt", "第二季/03.srt": the nearest folder that
  // names a season says which one.
  const folders = String(name).split(/[\\/]/).slice(0, -1).reverse();
  for (const dir of folders) {
    const m = dir.match(/(?:^|[^a-z])(?:season|s)[ ._-]*(\d{1,2})(?!\d)/i) || dir.match(/第\s*([\d一二三四五六七八九十]+)\s*季/);
    if (m) return { ...e, season: zhNumber(m[1]) };
  }
  return e;
}

function episodeInName(name) {
  const n = String(name || '').replace(/\\/g, '/').replace(/\.(srt|ass|ssa|vtt|zip|rar|7z)$/i, '');
  // A range is written E05-E06, E05E06 or E05-06 and goes up; "E03 - 720p"
  // and "E12 - 7 Days" are one episode.
  let m = n.match(/s(\d{1,2})[ ._-]*e(\d{1,4})(?:(?:-?e|-)(\d{1,4})(?![\dpi]))?/i);
  if (m) return { season: +m[1], episodes: [+m[2], m[3] && notYear(m[3]) && +m[3] > +m[2] ? +m[3] : +m[2]] };
  m = n.match(/(?:^|[^\d])(\d{1,2})x(\d{1,3})(?:[^\d]|$)/i);
  if (m) return { season: +m[1], episodes: [+m[2], +m[2]] };
  m = n.match(/第\s*([\d一二三四五六七八九十]+)\s*季.*?第\s*([\d一二三四五六七八九十]+)\s*[集话話回]/);
  if (m) return { season: zhNumber(m[1]), episodes: [zhNumber(m[2]), zhNumber(m[2])] };
  m = n.match(/第\s*([\d一二三四五六七八九十]+)\s*[集话話回]/);
  if (m) return { season: null, episodes: [zhNumber(m[1]), zhNumber(m[1])] };
  m = n.match(/(?:^|[^a-z])(?:ep?|episode)[ ._-]*(\d{1,4})(?:[^\d]|$)/i);
  if (m && notYear(m[1])) return { season: null, episodes: [+m[1], +m[1]] };
  // Anime fansub style: "[Group] Title - 02 (1080p)", "Title - 26v2 [ABCD]".
  m = n.match(/\s-\s*(\d{1,4})(?:v\d+)?(?=\s|$|[[(])/);
  if (m && notYear(m[1])) return { season: null, episodes: [+m[1], +m[1]] };
  // "[Group][Title][07][1080p]"; a bracketed resolution is not an episode.
  for (const b of n.matchAll(/\[(\d{2,4})(?:v\d+)?\]/g)) {
    if (notYear(b[1]) && !RESOLUTIONS.has(+b[1])) return { season: null, episodes: [+b[1], +b[1]] };
  }
  // A bare two-digit number at the end: "Title 07", "07.ass". Not the end of
  // a range, date or "5.10" ("01-12"), and not "Season 02" or "Part 02".
  m = n.match(/(?<=^|[ ._\-/])(?<!(?:^|[ ._\-[(/])\d+[.\-~])(?<!(?:season|part|disc|vol)[ ._-]*)(\d{2})$/i);
  if (m) return { season: null, episodes: [+m[1], +m[1]] };
  return null;
}

// Long-running anime (One Piece, Detective Conan, Naruto Shippuden) are filed
// on subtitle sites by absolute episode number, often as season 1: the video
// "One.Piece.S23E10.Episode.1165..." is episode 1165 there. The number from a
// release name: "Episode.1165" / "Ep 1165", "E1165" (not the E of "S23E10"),
// "- 1165", or a three/four-digit number right after the show's name
// ("One.Piece.1165.1080p"). null when the name carries none.
export function absoluteEpisodeOf(name, showNames = []) {
  const n = String(name || '').replace(/\.(mkv|mp4|avi|m4v|ts|webm)$/i, '');
  const num = (d) => (d && notYear(d) && +d > 0 ? +d : null);
  let m = n.match(/(?:^|[^a-z])ep(?:isode)?[ ._-]*(\d{1,4})(?!\d)/i);
  if (m) return num(m[1]);
  m = n.match(/(?:^|[ ._\-[(])e(\d{3,4})(?!\d)/i);
  if (m) return num(m[1]);
  m = n.match(/\s-\s*(\d{2,4})(?:v\d+)?(?=[\s.[(]|$)/);
  if (m) return num(m[1]);
  for (const show of showNames) {
    const words = titleWords(show);
    if (!words.length) continue;
    const esc = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    // "[Group] " in front is allowed; "1080p" / "1080i" is a resolution, not an episode.
    const re = new RegExp(`^(?:\\[[^\\]]*\\][ ._-]*)?${esc.join('[^\\p{L}\\p{N}]+')}[^\\p{L}\\p{N}]+(\\d{3,4})(?!\\d)(?![pi](?![a-z]))`, 'iu');
    m = n.match(re);
    if (m && num(m[1])) return num(m[1]);
  }
  return null;
}

// true / false when the name says which episode it is; null when it doesn't.
export function nameMatchesEpisode(name, season, episode) {
  const ep = episodeOf(name);
  if (!ep) return null;
  if (ep.season != null && ep.season !== season) return false;
  return episode >= ep.episodes[0] && episode <= ep.episodes[1];
}

// Episode number counted from the start of the show: season 2 episode 2 of a
// show with a 24-episode first season is 26. null when it can't be worked out.
export function runningTotal(seasonEpisodeCounts, season, episode) {
  if (season == null || season < 2) return null;
  let before = 0;
  for (let s = 1; s < season; s++) {
    if (!seasonEpisodeCounts?.[s]) return null; // incomplete season list
    before += seasonEpisodeCounts[s];
  }
  return before + episode;
}

// From a pack's files, the ones for this episode. `absolute` is the episode's
// running-total number (see above), used by packs that number a whole show
// 01, 02 … 48 without seasons, or file it all as season 1 ("S01E1165" for
// season 23's episode 10). A lone file with no episode marker is kept.
// `seasonCount` is how many episodes this season has: the absolute number is
// then used only when the pack numbers past it (in a pack of this season
// alone, "08" is episode 8, not season 2's first).
export function pickEpisodeFiles(files, season, episode, absolute = null, seasonCount = null) {
  const info = files.map((f) => episodeOf(f.name));
  const inRange = (ep, n) => n >= ep.episodes[0] && n <= ep.episodes[1];
  const matches = files.filter((f) => nameMatchesEpisode(f.name, season, episode) === true);
  const absoluteSeason = (s) => s == null || (s === 1 && season > 1);
  const highest = () => Math.max(0, ...info.filter((e) => e && absoluteSeason(e.season)).map((e) => e.episodes[1]));
  if (absolute != null && (seasonCount == null || highest() > seasonCount)) {
    const byAbsolute = files.filter((_, i) => info[i] && absoluteSeason(info[i].season) && inRange(info[i], absolute));
    if (byAbsolute.length) {
      // In such a pack a bare "02" is season 1's episode 2, not this one.
      const withSeason = files.filter((_, i) => info[i]?.season === season && inRange(info[i], episode));
      return [...new Set([...withSeason, ...byAbsolute])];
    }
  }
  if (matches.length) return matches;
  return files.length === 1 && info[0] === null ? files : [];
}

// Episode titles. A release name like
// "Kitchen.Nightmares.US.S09E01.Freddys.Steak.House.1080p.DSNP.WEB-DL..."
// names the episode after its number; providers may number episodes
// differently (streaming services vs TV order), so the title is what settles
// which episode the video is.
const RELEASE_TAG = new RegExp(
  '^(' +
    [
      '\\d{3,4}[pi]', '[48]k', 'uhd', 'hd', 'sd', 'fhd',
      'web', 'web-?dl', 'web-?rip', 'webrip', 'webdl', 'blu-?ray', 'bd', 'bdrip', 'brrip', 'bdremux', 'remux', 'hdtv', 'pdtv', 'dvd', 'dvdrip', 'dvdscr', 'hdrip', 'hdcam', 'cam', 'ts', 'tc',
      'amzn', 'nf', 'dsnp', 'dnsp', 'hmax', 'max', 'atvp', 'hulu', 'pcok', 'pmtp', 'stan', 'crav', 'itunes', 'it', 'red', 'cr', 'funi', 'ip', 'bbc', 'roku', 'tubi', 'vudu', 'sho', 'hbo', 'disney',
      'x26[45]', 'h26[45]', 'h', 'hevc', 'avc', 'xvid', 'divx', 'av1', 'vp9', 'mpeg2?',
      'aac\\d*', 'ac3', 'eac3', 'dd\\+?\\d*', 'ddp\\d*', 'dts(-?hd)?', 'truehd', 'atmos', 'flac', 'mp3', 'opus', 'lpcm', 'pcm',
      'hdr\\d*\\+?', 'dv', 'dovi', 'sdr', '10-?bit', '8-?bit', 'hlg',
      'proper', 'repack', 'rerip', 'internal', 'real', 'readnfo', 'multi', 'dual', 'subbed', 'dubbed', 'extended', 'uncut', 'unrated', 'limited', 'complete', 'hybrid',
      '(19|20)\\d{2}',
    ].join('|') +
    ')$',
  'i',
);

// Languages (names and the codes release names use) and services. A "title"
// made of these alone ("KOREAN", "German.DL") is not one.
const NOT_A_TITLE = new Set(
  ('english german french spanish italian portuguese russian japanese korean chinese mandarin cantonese hindi tamil telugu ' +
    'thai vietnamese indonesian malay arabic hebrew turkish polish dutch swedish norwegian danish finnish nordic ' +
    'czech hungarian greek romanian ukrainian castellano latino truefrench vostfr subfrench vff vfq ' +
    'eng ger deu fre fra spa esp ita jpn jap kor chi zho chs cht rus pol nld swe nor dan fin hin tha vie ara heb tur por ptbr ' +
    'audio sub subs multisub multisubs dl ml ' +
    'netflix amazon crunchyroll funimation paramount peacock hotstar viki viu iqiyi iq wetv youku tving wavve kocowa bilibili baha abema hidive next').split(' '),
);
// "Episode 3", "Episode #1.3": a number, not a name.
const isNumbered = (words) => words[0] === 'episode' && words.length >= 2 && words.length <= 3 && words.slice(1).every((w) => /^\d+$/.test(w));

// The words a release name puts after its episode marker (S09E01, 1x05, E05
// or a date) and before the first quality / source / service / codec tag,
// lower case: "freddys steak house". null when there are none, or they name
// no episode (NOT_A_TITLE, "Episode 3").
export function episodeTitleOf(name) {
  const title = titleText(name);
  if (title == null) return null;
  const words = titleWords(title);
  return isNumbered(words) || words.every((w) => NOT_A_TITLE.has(w)) ? null : title;
}

// The same words as they stand, whatever they are.
function titleText(name) {
  const n = String(name || '').replace(/\.(mkv|mp4|avi|m4v|ts|webm|srt|ass|ssa|vtt)$/i, '');
  const markers = [
    /(?:^|[ ._\-[(])s\d{1,2}[ ._-]*e\d{1,3}(?:(?:-?e|-)\d{1,3}(?![\dpi])|[ ._-]*[-~]?[ ._-]*e\d{1,3})*(?=[ ._\-\])]|$)/i,
    /(?:^|[ ._\-[(])\d{1,2}x\d{1,3}(?=[ ._\-\])]|$)/i,
    /(?:^|[ ._\-[(])(?:19|20)\d{2}[ ._-]\d{2}[ ._-]\d{2}(?=[ ._\-\])]|$)/,
    /(?:^|[ ._\-[(])e(?:p)?\d{1,3}(?=[ ._\-\])]|$)/i,
  ];
  let rest = null;
  for (const re of markers) {
    const m = n.match(re);
    if (m) {
      rest = n.slice(m.index + m[0].length);
      break;
    }
  }
  if (rest == null) return null;
  const words = [];
  for (const tok of rest.split(/[ ._]+/).filter(Boolean)) {
    // A release group glued on with "-" ends the name: "H.264-RAWR".
    if (tok === '-') continue; // "S01E02 - Title"
    if (RELEASE_TAG.test(tok) || /^[[(-]/.test(tok)) break;
    const [head, ...glued] = tok.split('-');
    if (glued.length && (RELEASE_TAG.test(head) || RELEASE_TAG.test(tok))) break;
    words.push(tok);
  }
  const title = words.join(' ').replace(/^[\s-]+|[\s-]+$/g, '').toLowerCase();
  return /[a-z\p{L}]/u.test(title) ? title : null;
}

// The episode after this one, by Cinemeta's episodes per season: the next in
// the season, or episode 1 of the next season after the last one. null when
// Cinemeta does not know the season or there is no next one.
export function nextEpisodeOf({ imdbId, season, episode }, seasonEpisodeCounts) {
  const inSeason = seasonEpisodeCounts?.[season];
  if (!inSeason || season == null || episode == null) return null;
  if (episode < inSeason) return { imdbId, season, episode: episode + 1 };
  if (seasonEpisodeCounts[season + 1]) return { imdbId, season: season + 1, episode: 1 };
  return null;
}

// A guess at the next episode's release file name, from this one's: the same
// release with the episode number changed ("Show.S01E04.1080p.WEB-GRP.mkv" ->
// "Show.S01E05.1080p.WEB-GRP.mkv", also "1x04"). null when the name carries no
// single SxxEyy / NxNN marker for `from`, or names its episode (an episode
// title in the next one's name would differ, so the guess could not match).
export function nextEpisodeFilename(name, from, to) {
  // "Episode 3" would be the wrong number in the next one's name.
  if (!name || episodeTitleOf(name) || isNumbered(titleWords(titleText(name)))) return null;
  const e = episodeOf(name);
  if (!e || e.season !== from.season || e.episodes[0] !== from.episode || e.episodes[1] !== from.episode) return null;
  const pad = (n, like) => String(n).padStart(like.length, '0');
  let out = null;
  const sxe = name.replace(/(s)(\d{1,2})([ ._-]*e)(\d{1,4})/i, (m, s, sn, mid, en) => {
    if (+sn !== from.season || +en !== from.episode) return m;
    out = true;
    return `${s}${pad(to.season, sn)}${mid}${pad(to.episode, en)}`;
  });
  if (out) return sxe;
  const nx = name.replace(/(^|[^\d])(\d{1,2})(x)(\d{1,3})(?=[^\d]|$)/i, (m, pre, sn, x, en) => {
    if (+sn !== from.season || +en !== from.episode) return m;
    out = true;
    return `${pre}${pad(to.season, sn)}${x}${pad(to.episode, en)}`;
  });
  return out ? nx : null;
}

const TITLE_FILLER = new Set(['the', 'a', 'an', 'part', 'pt']);
const titleWords = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/['’‘`´]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);

// The words that name the episode: show name in front and filler words
// ("the", "a", "part") dropped. [] means the title tells nothing.
export function episodeTitleWords(title, showNames = []) {
  let words = titleWords(title);
  for (const show of showNames) {
    const sw = titleWords(show).filter((w) => !TITLE_FILLER.has(w));
    const lead = words.filter((w) => !TITLE_FILLER.has(w)).slice(0, sw.length);
    if (sw.length && lead.length === sw.length && lead.every((w, i) => w === sw[i])) {
      // drop words up to and including the show name's last word
      let seen = 0;
      let cut = 0;
      for (; cut < words.length && seen < sw.length; cut++) if (!TITLE_FILLER.has(words[cut])) seen++;
      words = words.slice(cut);
      break;
    }
  }
  words = words.filter((w) => !TITLE_FILLER.has(w));
  return isNumbered(words) ? [] : words;
}

// Common English words a title may hold that say nothing about one episode.
const COMMON = new Set(
  ('and or of in on at to for from with by into over under about after before is are was were be been ' +
    'it its this that these those my your his her our their you we they he she i me us them ' +
    'not no yes all one two three new old big little good bad best last first more most ' +
    'up down out off back again just only very too so then than when where what who why how ' +
    'man men woman women day night time way home life love world episode chapter season finale special pilot').split(' '),
);
// "freddys" and "freddy" alike; short words left as they are.
const stem = (w) => (w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);

// The words of an episode title worth looking for in its dialogue: no show
// name (in front or anywhere), no filler or common words, no numbers, no
// words under 3 letters; stemmed ("freddys" -> "freddy"), unique.
export function distinctiveWords(title, showNames = []) {
  const show = new Set(showNames.flatMap((s) => titleWords(s)).map(stem));
  const out = [];
  for (const w of episodeTitleWords(title, showNames).map(stem)) {
    if (w.length < 3 || /^\d+$/.test(w) || COMMON.has(w) || show.has(w) || out.includes(w)) continue;
    out.push(w);
  }
  return out;
}

// How often each word occurs in some dialogue lines, compared like
// distinctiveWords (lower case, no apostrophes, stemmed): { word: count }.
export function wordCounts(words, lines) {
  const counts = new Map(words.map((w) => [w, 0]));
  for (const line of lines) {
    for (const w of titleWords(line)) {
      const s = stem(w);
      if (counts.has(s)) counts.set(s, counts.get(s) + 1);
    }
  }
  return Object.fromEntries(counts);
}

// true / false when both titles say something; null ("unknown") when either
// is empty or only the show's name. They match when every word of the
// shorter one is in the longer one.
export function episodeTitlesMatch(a, b, showNames = []) {
  const wa = episodeTitleWords(a, showNames);
  const wb = episodeTitleWords(b, showNames);
  if (!wa.length || !wb.length) return null;
  const [short, long] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
  const set = new Set(long);
  return short.every((w) => set.has(w));
}
