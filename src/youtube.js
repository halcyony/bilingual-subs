// Subtitles for the Cinema add-on's YouTube dramas ("huayu-t1358:1:4"). The
// Chinese is the video's own subtitle track, collected on the owner's PC and
// imported with bin/import-tracks.js: nothing here ever asks YouTube. The
// Chinese keeps its own timing. The English comes from a subtitle site when a
// human-made file fits the track, else it is machine-translated from the Chinese.
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { gunzip } from 'node:zlib';
import * as OpenCC from 'opencc-js';
import { promisify } from 'node:util';
import { config } from './config.js';
import { align } from './align.js';
import { cleanCues, repairLine } from './clean.js';
import { scriptOf } from './detect.js';
import { runningTotal, videoLabel, YOUTUBE_ID } from './episode.js';
import { cleanEnglish } from './merge.js';
import { downloadAndAnalyse, noSubtitles, prefilter, searchAll, selectForDownload, seriesMeta } from './pipeline.js';
import { readable } from './layout.js';
import { toSrt } from './subtitle.js';
import { translationConfigured } from './translate.js';
import { showImdb, spokenIn } from './youtube-shows.js';

const unzip = promisify(gunzip);

export const trackFile = (showId) => path.join(config.tracksDir, `${showId}.json.gz`);

// The last few shows read, so a large library is not all held in memory. A
// file that changed (a new import) is read again.
const KEEP_SHOWS = 3;
const shows = new Map(); // file -> { stamp, show }

export async function loadShow(showId, log = console.log) {
  if (!YOUTUBE_ID.test(showId)) return null;
  const file = trackFile(showId);
  try {
    const info = await stat(file);
    const stamp = `${info.mtimeMs}:${info.size}:${info.ino}`;
    let entry = shows.get(file);
    if (entry?.stamp !== stamp) {
      const show = JSON.parse((await unzip(await readFile(file))).toString('utf8'));
      if (!show?.episodes || typeof show.episodes !== 'object') throw new Error('no episodes in it');
      entry = { stamp, show };
    }
    shows.delete(file);
    shows.set(file, entry);
    while (shows.size > KEEP_SHOWS) shows.delete(shows.keys().next().value);
    return entry.show;
  } catch (e) {
    if (e.code !== 'ENOENT') log(`saved tracks of ${showId} cannot be read: ${e.message}`);
    return null;
  }
}

/**
 * A saved track ([[startMs, durationMs, text], ...]) as cues: sorted, the lines
 * inside a cue joined, each cue ending where the next one starts, repeats and
 * empty ones dropped. Start times are never changed. Two different texts
 * starting at the same moment become one cue.
 */
export function trackCues(raw) {
  const sorted = (Array.isArray(raw) ? raw : [])
    .filter((c) => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]) && c[0] >= 0 && c[1] > 0 && typeof c[2] === 'string')
    .map(([start, duration, text]) => ({ start, end: start + duration, text: text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join(' ') }))
    .filter((c) => c.text)
    .sort((a, b) => a.start - b.start);
  const out = [];
  for (const c of sorted) {
    const last = out.at(-1);
    if (last && last.start === c.start) {
      if (!last.parts.includes(c.text)) last.parts.push(c.text);
      last.end = Math.max(last.end, c.end);
      continue;
    }
    if (last) last.end = Math.min(last.end, c.start);
    out.push({ start: c.start, end: c.end, parts: [c.text] });
  }
  return out.map(({ start, end, parts }) => ({ start, end, text: parts.join(' ') }));
}

// Punctuation of the small-form block, as some tracks have it.
const SMALL_FORMS = { '﹐': '，', '﹑': '、', '﹔': '；', '﹕': '：', '﹖': '？', '﹗': '！', '︰': '：' };
const WIDE = { ',': '，', '?': '？', '!': '！', ':': '：', ';': '；' };
// Half-width punctuation next to Chinese: after a Chinese character or closing
// mark, or before a Chinese character or opening mark. English inside a
// Chinese line ("YES, SIR") and numbers ("1,000") keep theirs.
const AFTER_CHINESE = /(?<=[\p{Script=Han}…”」』》）＞]) ?([,?!:;])(?!\d) ?/gu;
const BEFORE_CHINESE = /([,?!:;]) ?(?=[\p{Script=Han}“「『《（＜])/gu;
// Only box and shape glyphs: nothing to read.
const SHAPES_ONLY = /^[\s\u2580-\u25ff]+$/;
const TOO_SHORT_MS = 300;
const SHORT_SHOWN_MS = 500;

function tidyText(text) {
  const line = repairLine(text)
    .replace(/[﹐﹑﹔﹕﹖﹗︰]/g, (c) => SMALL_FORMS[c])
    // Full-width Latin letters and digits.
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    // Runs of wide spaces (between two speakers' lines) become one.
    .replace(/[ \t]*\u3000[ \t\u3000]*/g, '\u3000')
    .replace(/\t/g, ' ');
  return /\p{Script=Han}/u.test(line)
    ? line.replace(AFTER_CHINESE, (_, c) => WIDE[c]).replace(BEFORE_CHINESE, (_, c) => WIDE[c])
    : line;
}

/**
 * The repairs made when a track is read (the saved file stays as imported):
 * punctuation and spacing, cues of shapes only dropped, and a cue too short to
 * read held a little longer where there is room. No words are removed and
 * start times are never changed. clean.js's cleanCues is not used here: on the
 * imported tracks the only cue it removed was dialogue with a web address.
 */
export function tidyTrack(cues) {
  const kept = cues.map((c) => ({ ...c, text: tidyText(c.text) })).filter((c) => c.text && !SHAPES_ONLY.test(c.text));
  return kept.map((c, i) => (c.end - c.start < TOO_SHORT_MS
    ? { ...c, end: Math.max(c.end, Math.min(c.start + SHORT_SHOWN_MS, kept[i + 1]?.start ?? Infinity)) }
    : c));
}

const episodeKey = (v) => `${v.season}:${v.episode}`;

async function savedTrack(video, log) {
  const show = await loadShow(video.imdbId, log);
  const track = show && Object.hasOwn(show.episodes, episodeKey(video)) ? show.episodes[episodeKey(video)] : null;
  const cues = tidyTrack(trackCues(track?.cues));
  return cues.length ? { show, cues } : null;
}

// OpenCC with the Taiwan variants, which also turns 著 into 着 where it is that
// word (著名 stays). detect.js's converter leaves it.
const toMainland = OpenCC.Converter({ from: 'tw', to: 'cn' });

// Returns the same array when nothing was changed.
function simplified(cues) {
  if (!config.toSimplified) return cues;
  const traditional = scriptOf(cues.map((c) => c.text).join('\n')).script === 'traditional';
  let changed = false;
  const out = cues.map((c) => {
    // 甚么 is what the converter makes of 甚麼; Simplified Chinese writes 什么.
    const text = (traditional ? toMainland(c.text) : c.text).replaceAll('甚么', '什么');
    changed ||= text !== c.text;
    return { ...c, text };
  });
  return changed ? out : cues;
}

/** The episode's Chinese alone, shown while its English is being made ([] without a saved track). */
export async function chineseCues(video, log = console.log) {
  const track = await savedTrack(video, log);
  return track ? simplified(track.cues) : [];
}

export const hasTrack = async (video, log = console.log) => Boolean(await savedTrack(video, log));

// The episode to prepare ahead: the next number of the season, or after the
// season's last saved one, episode 1 of the next season. Saved tracks only.
export async function nextTrack(video) {
  const { imdbId, season, episode } = video;
  const next = { imdbId, season, episode: episode + 1 };
  if (await hasTrack(next, () => {})) return next;
  const show = await loadShow(imdbId, () => {});
  const later = Object.keys(show?.episodes || {}).some((k) => {
    const [s, e] = k.split(':').map(Number);
    return s === season && e > episode;
  });
  const first = { imdbId, season: season + 1, episode: 1 };
  return !later && (await hasTrack(first, () => {})) ? first : null;
}

const overlap = (a, b) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
// English-only time shorter than this is not worth a cue of its own (merge.js).
const MIN_FREE_MS = 500;

const englishLine = (text, soundTags) => (soundTags
  ? text.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l && !/^-\s*$/.test(l)).join(' ')
  : cleanEnglish(text));

/**
 * English cues (already aligned) put under the Chinese ones. Unlike
 * mergeBilingual (merge.js) the Chinese is the timeline: its cues keep their
 * times. Returns { cues, share }: share is the part of the Chinese cues that
 * got an English line.
 */
export function pairEnglish(zh, en, { soundTags = true } = {}) {
  const lines = en.map((c) => ({ start: c.start, end: c.end, text: englishLine(c.text, soundTags) })).filter((c) => c.text);
  const slots = zh.map((c) => ({ ...c, en: [] }));
  const loose = [];
  for (const e of lines) {
    let best = null;
    for (const z of slots) if (overlap(z, e) > (best ? overlap(best, e) : 0)) best = z;
    // The overlap merge.js asks for before two lines belong together.
    if (best && overlap(best, e) >= 0.3 * Math.min(e.end - e.start, best.end - best.start)) best.en.push(e);
    else loose.push(e);
  }
  // One English line over several Chinese cues shows under each of them
  // (merge.js's rule for joining: it covers at least half of the other).
  const placed = slots.flatMap((z) => z.en);
  for (const z of slots.filter((s) => !s.en.length)) {
    const over = placed.filter((e) => overlap(z, e) >= 0.5 * (z.end - z.start));
    if (over.length) z.en.push(over.reduce((a, b) => (overlap(z, b) > overlap(z, a) ? b : a)));
  }
  // English with no Chinese of its own (a sign, a song): in the free time.
  const alone = [];
  for (const e of loose) {
    const busy = slots.filter((z) => overlap(z, e) > 0);
    let free = { start: e.start, end: e.start };
    let at = e.start;
    for (const z of [...busy, { start: e.end, end: e.end }]) {
      const gap = { start: at, end: Math.min(z.start, e.end) };
      if (gap.end - gap.start > free.end - free.start) free = gap;
      at = Math.max(at, z.end);
    }
    if (!busy.length) alone.push(e);
    else if (free.end - free.start >= MIN_FREE_MS) alone.push({ ...free, text: e.text });
    else busy.reduce((a, b) => (overlap(b, e) > overlap(a, e) ? b : a)).en.push(e);
  }
  const share = slots.filter((z) => z.en.length).length / (slots.length || 1);
  const cues = [
    ...slots.map((z) => ({
      start: z.start,
      end: z.end,
      text: [z.text, [...z.en].sort((a, b) => a.start - b.start).map((e) => e.text).join(' ')].filter(Boolean).join('\n'),
    })),
    ...alone,
  ].sort((a, b) => a.start - b.start);
  return { cues, share };
}

// An English file is used only when this share of the Chinese cues gets a line
// from it. A bilingual file needs both languages on 0.4 of its cues
// (detect.js), which dialogue that merely happens to overlap can also reach;
// parts.js asks for 0.6 of a file's lines to fit before it takes them into a
// film, and the same figure is used here. A half file (share about 0.5) fails.
export const MIN_PAIRED = 0.6;
const MAX_CANDIDATES = 3;

// The first human-made English file from the sites that fits the Chinese
// track, as { cues, reference } or null.
async function findEnglish({ show, video, zh, soundTags, trouble, log }) {
  const { season, episode } = video;
  const imdbId = show.imdb;
  const meta = seriesMeta(imdbId, log);
  const found = await searchAll({ imdbId, season, episode, meta }, log, trouble);
  const english = prefilter(found, null, 'zh', log).filter((r) => r.side === 'en' && !r.ai
    && (r.seasonNumber == null || r.seasonNumber === season) && (r.episodeNumber == null || r.episodeNumber === episode));
  const { picked, deferred } = selectForDownload(english);
  const byDownloads = (list) => [...list].sort((a, b) => b.downloads - a.downloads);
  const queue = [...byDownloads(picked), ...byDownloads(deferred)];
  const ctx = { release: null, video: { imdbId, season, episode }, log, trouble, absolute: runningTotal((await meta).seasonEpisodeCounts, season, episode), seasonCount: (await meta).seasonEpisodeCounts?.[season] };
  let downloads = 0;
  let tried = 0;
  for (const r of queue) {
    if (downloads >= MAX_CANDIDATES || tried >= MAX_CANDIDATES) break;
    downloads++;
    for (const c of await downloadAndAnalyse(r, ctx)) {
      // Only files found by the IMDb id: a search by name brings other titles.
      if (c.lang !== 'en' || c.contentMarker || !c.byId || c.flags?.foreignPartsOnly || c.flags?.multiPart) continue;
      if (tried >= MAX_CANDIDATES) break;
      tried++;
      try {
        const { cues, timing } = await align(zh, c.cues);
        if (timing.kind === 'drift' && !timing.fixed) {
          log(`  not used ${c.id}: its timing can't be matched to the Chinese track (another cut or title)`);
          continue;
        }
        const tidy = config.cleanLines ? cleanCues(cues).cues : cues;
        const paired = pairEnglish(zh, tidy, { soundTags });
        const share = `${(paired.share * 100).toFixed(0)}% of the Chinese lines get an English one`;
        if (paired.share < MIN_PAIRED) {
          log(`  not used ${c.id}: ${share}, ${MIN_PAIRED * 100}% needed`);
          continue;
        }
        log(`  English from ${c.id} (${timing.kind}): ${share}`);
        return { cues: paired.cues, reference: c };
      } catch (e) {
        log(`  align failed ${c.id}: ${e.message}`);
      }
    }
  }
  log(tried ? '  no English file fits the track' : '  no human-made English subtitle found');
  return null;
}

// translateChineseCues of src/translate.js, loaded when first needed.
let translator = null;
/** For tests: replaces the translator (null puts the real one back). */
export const setTranslator = (fn) => {
  translator = fn;
};

const NOTE = '[Machine-translated English]';

// The track with machine-translated English, or null (the reason is logged).
async function translated({ zh, showId, title, trouble, log }) {
  if (!translationConfigured()) {
    log('  not translated: translation is off or not set up');
    return null;
  }
  try {
    const translate = translator ?? (await import('./translate.js')).translateChineseCues;
    if (typeof translate !== 'function') throw new Error('Chinese to English translation is not available');
    const t = await translate(zh, { title, log, show: showId, spoken: spokenIn(showId) });
    if (t?.lines?.length !== zh.length || !t.lines.some((l) => String(l || '').trim())) throw new Error('the translation does not match the track');
    const cues = zh.map((c, i) => ({ ...c, text: [c.text, String(t.lines[i] || '').replace(/\s+/g, ' ').trim()].filter(Boolean).join('\n') }));
    // Say once, at the start, that the English is machine-made.
    if (cues[0].start >= 3000) cues.unshift({ start: 0, end: 2500, text: NOTE });
    else {
      const [first, ...rest] = cues[0].text.split('\n');
      cues[0] = { ...cues[0], text: `${first}\n${[NOTE, ...rest].join(' ')}` };
    }
    return { cues, engine: t.engine };
  } catch (e) {
    if (e.code !== 'TRANSLATE_LIMIT') trouble.push(`translation: ${e.message}`);
    log(`  ${e.code === 'TRANSLATE_LIMIT' ? 'not translated' : 'translation failed'}: ${e.message}`);
    return null;
  }
}

/**
 * The subtitle of one YouTube episode, in the shape run() (pipeline.js)
 * returns. Throws NO_SUBTITLES when no track is saved. `translate: false`
 * never translates: without fitting English the mode is 'would-translate' and
 * there is no subtitle, so nothing is saved ahead of a real request.
 */
export async function runYouTube({ imdbId, season, episode, log = console.log, translate = true, soundTags = config.soundTags }) {
  const video = { imdbId, season, episode };
  const track = await savedTrack(video, log);
  if (!track) throw noSubtitles([], 'no saved track');
  const { show } = track;
  const zh = simplified(track.cues);
  log(`Episode: ${show.name || imdbId} (${show.year || '?'})  ${videoLabel(video)}  [saved YouTube track, ${zh.length} lines]`);
  if (zh !== track.cues) log('  converted to Simplified Chinese');
  const trouble = [];
  const done = (cues, mode, more = {}) => ({
    srt: cues && toSrt(readable(cues, log)),
    altSrt: null,
    altShiftMs: null,
    mode,
    chosen: null,
    reference: null,
    candidates: [],
    degraded: trouble.length > 0,
    trouble,
    ...more,
  });
  const imdb = showImdb(imdbId, show);
  if (imdb) {
    let english = null;
    try {
      english = await findEnglish({ show: { ...show, imdb }, video, zh, soundTags, trouble, log });
    } catch (e) {
      trouble.push(`English search: ${e.message}`);
      log(`  English search failed: ${e.message}`);
    }
    if (english) {
      log(`== Result: merged from the saved track + ${english.reference.id} (${english.cues.length} cues)`);
      return done(english.cues, 'merged', { reference: english.reference });
    }
  } else {
    log('  the show has no IMDb number: no English to search for');
  }
  if (!translate) {
    log('== Result: would machine-translate the track (translation turned off)');
    return done(null, 'would-translate', { degraded: true });
  }
  const t = await translated({ zh, showId: imdbId, title: show.name || null, trouble, log });
  if (t) {
    log(`== Result: English translated by ${t.engine} (${t.cues.length} cues)`);
    return done(t.cues, 'translated', { chosen: { id: `track (${t.engine})`, ai: `machine-translated by ${t.engine}` }, degraded: true });
  }
  log(`== Result: chinese-only (${zh.length} cues)`);
  return done(zh, 'chinese-only', { degraded: true });
}
