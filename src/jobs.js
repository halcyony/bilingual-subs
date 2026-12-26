import { mkdir, readdir, readFile, rename, rm, writeFile, stat, utimes } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { config } from './config.js';
import { run, seriesMeta, RULER_WAIT_MS } from './pipeline.js';
import { episodeTitleOf, episodeTitlesMatch, videoKey, videoLabel, isEpisode, isYouTube, nextEpisodeOf, nextEpisodeFilename, YOUTUBE_ID } from './episode.js';
import { hasTrack, nextTrack, runYouTube } from './youtube.js';
import { recordJob, watchLine } from './report.js';
import { releaseMatch } from './release.js';
import { askRealName, realNameOf } from './names.js';
import { noteEpisode } from './season.js';
import { LIMIT_REACHED } from './translate.js';
import { findRuler as rulerOfCopy, readerFor, chooseTrack } from './ruler.js';
import { readText, usable } from './builtin.js';
import { classify } from './detect.js';
import { signsFileOf } from './signs.js';

// Finished subtitles are stored on disk per (IMDb id, release filename), so a
// movie is only searched once. Failures are remembered for a while so a movie
// with no Chinese subs doesn't re-query every provider on every play.
const FAIL_TTL_MS = 6 * 60 * 60 * 1000;
// A failure caused by something temporary (a provider down, a download quota
// used up) is retried much sooner than "nothing exists".
const RETRY_TTL_MS = 10 * 60 * 1000;
// The first time it is most often a hiccup of one site: opening the title again
// after a minute searches again. A failure within half an hour of the last one
// gets the 10 minutes. Not when the monthly translation limit is the reason.
const RETRY_SOON_MS = 60 * 1000;
const SOON_AGAIN_AFTER_MS = 30 * 60 * 1000;
async function retryTtl(key, error) {
  if (error.message.includes(LIMIT_REACHED)) return RETRY_TTL_MS;
  const last = await readFile(failPath(key), 'utf8').then((t) => JSON.parse(t)?.at).catch(() => null);
  return Date.now() - last < SOON_AGAIN_AFTER_MS ? RETRY_TTL_MS : RETRY_SOON_MS;
}
// A saved subtitle is rebuilt in the background when it is next played after
// this long: better subtitles may have been uploaded since. Sooner if a
// provider failed while it was built.
const REFRESH_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
const REFRESH_DEGRADED_AFTER_MS = 6 * 60 * 60 * 1000;
const MAX_PARALLEL = 2;
// How good each result mode is: a rebuild never replaces a higher one.
const RANK = { merged: 3, bilingual: 3, 'chinese-only': 2, translated: 1 };

// Chinese files a viewer reported as wrong (the status page), per videoKey, in
// logs/verdicts.json: { "<videoKey>": [{ id, hash, at }] }. Every build of the
// title leaves them out, under any file name.
const verdictsFile = () => path.join(config.logsDir, 'verdicts.json');
let verdictQueue = Promise.resolve();
export async function readVerdicts() {
  try {
    const all = JSON.parse(await readFile(verdictsFile(), 'utf8'));
    if (!all || typeof all !== 'object' || Array.isArray(all)) throw new Error('logs/verdicts.json is not a list of titles');
    return all;
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw e;
  }
}
// The ids and content hashes to leave out for a title. A broken file must not
// stop subtitles being made.
async function bannedFor(video) {
  try {
    await verdictQueue;
    return ((await readVerdicts())[videoKey(video)] || []).flatMap((v) => [v.id, v.hash].filter(Boolean));
  } catch {
    return [];
  }
}
// `change` gets the title's list and returns the new one. A file that can't be
// read is left alone (the call fails) rather than overwritten.
function changeVerdicts(video, change) {
  const done = verdictQueue.then(async () => {
    const all = await readVerdicts();
    const list = change(all[videoKey(video)] || []);
    if (list.length) all[videoKey(video)] = list;
    else delete all[videoKey(video)];
    await mkdir(config.logsDir, { recursive: true });
    await writeAtomic(verdictsFile(), JSON.stringify(all));
  });
  verdictQueue = done.catch(() => {});
  return done;
}

const inFlight = new Map(); // key -> Promise<{ok, file?, error?}>
const refreshing = new Map(); // key -> Promise<boolean>
let running = 0;
const waiting = [];

// `video` is { imdbId, season, episode }.
// Bump when saved results should be rebuilt (e.g. a new output format). The
// downloads behind them stay cached, so a rebuild costs no download quota.
// v2: alternative-timing file.
const RESULT_VERSION = 2;

export const jobKey = (video, filename) =>
  // A YouTube video's file name says nothing: one result per episode.
  createHash('sha1').update(`${videoKey(video)}|${(!isYouTube(video) && filename) || ''}|v${RESULT_VERSION}`).digest('hex').slice(0, 20);

const srtPath = (key) => path.join(config.resultsDir, `${key}.srt`);
// Same subtitle in the other timing group's timing (see pipeline.js), if any.
const altPath = (key) => path.join(config.resultsDir, `${key}.alt.srt`);
// The second best subtitle ("wrong subtitle? try next"), and the note that
// there is none.
const nextPath = (key) => path.join(config.resultsDir, `${key}.next.srt`);
const nextFailPath = (key) => path.join(config.resultsDir, `${key}.next.fail.json`);
// When the result was built and whether anything failed on the way
// (`degraded`: rebuild soon), its mode, the Chinese file used (`zh`, its id;
// `zhHash`, its content), whether the saved subtitle itself
// was built with nothing failing (`clean`), and which video and file name it
// is for (`video`, `filename`; see otherResult), and the real release name used
// for a scrambled one (`matchedAs`; see names.js).
const metaPath = (key) => path.join(config.resultsDir, `${key}.meta.json`);
const failPath = (key) => path.join(config.resultsDir, `${key}.fail.json`);

async function exists(p) {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

// Write through a temp file so a reader never sees a half-written subtitle.
async function writeAtomic(file, data, tmp = `${file}.tmp`) {
  await writeFile(tmp, data, 'utf8');
  await rename(tmp, file);
}
// The same for the small files beside it. A name of its own each time: two
// writes of one of them may overlap.
let writes = 0;
const writeJson = (file, value) => writeAtomic(file, JSON.stringify(value), `${file}.${++writes}.tmp`);

// The signs (signs.js) of a saved subtitle are kept beside it, so that every
// entry can be made from the saved copy. No file: no signs. Written before the
// subtitle, which is what says a result is there.
async function writeSigns(srtFile, signs) {
  if (signs?.length) await writeJson(signsFileOf(srtFile), signs);
  else await rm(signsFileOf(srtFile), { force: true });
}
export async function readSigns(srtFile) {
  try {
    const signs = JSON.parse(await readFile(signsFileOf(srtFile), 'utf8'));
    return Array.isArray(signs) ? signs : [];
  } catch {
    return [];
  }
}
const removeSubtitle = async (srtFile) => {
  await rm(srtFile, { force: true });
  await rm(signsFileOf(srtFile), { force: true });
};

// Fields not given here are kept from the meta already there.
async function writeMeta(key, changes) {
  let old = {};
  try {
    old = JSON.parse(await readFile(metaPath(key), 'utf8'));
  } catch {}
  await writeJson(metaPath(key), { ...old, ...changes, at: Date.now() });
}

// A saved subtitle that is still played keeps a recent date, so housekeeping
// (which goes by it) does not delete it as unused.
const touch = async (key) => {
  const now = new Date();
  for (const f of [srtPath(key), altPath(key), nextPath(key)].flatMap((s) => [s, signsFileOf(s)])) await utimes(f, now, now).catch(() => {});
};

async function slot() {
  if (running < MAX_PARALLEL) {
    running++;
    return;
  }
  // release() hands its place straight over.
  await new Promise((resolve) => waiting.push(resolve));
}
function release() {
  const next = waiting.shift();
  if (next) return next();
  running--;
  wake();
}

// A rebuild of a saved subtitle takes none of the viewers' places: rebuilds
// have one of their own, so a viewer never waits for them. Other background
// work (prefetch, the daily search) starts when nothing else runs.
let asking = 0; // viewers' searches waiting for a background search of their title
let rebuildRunning = false;
const started = new Set(); // keys whose rebuild has started
const idleWaiters = [];
const wake = () => idleWaiters.splice(0).forEach((r) => r());
// Resolves when no viewer's search and no rebuild is under way.
async function idle() {
  while (running || waiting.length || asking || rebuildRunning) await new Promise((r) => idleWaiters.push(r));
}
async function rebuildTurn(key) {
  while (rebuildRunning) await new Promise((r) => idleWaiters.push(r));
  rebuildRunning = true;
  started.add(key);
}
function endRebuild(key) {
  rebuildRunning = false;
  started.delete(key);
  wake();
}

const labelOf = (video, filename) => `[${videoLabel(video)}${filename ? ` ${filename.slice(0, 40)}` : ''}]`;
// Keys of jobs that are machine-translating right now (it may cost money), so
// the "being prepared" placeholder can say so.
const translating = new Set();
export const isTranslating = (key) => translating.has(key);
// IMDb ids (a whole title) or videoKeys (one episode) that are never
// machine-translated: what the self-check asks for. A held episode does not
// start a next-episode prefetch either.
export const neverTranslate = new Set();
const heldBack = (video) => neverTranslate.has(video.imdbId) || neverTranslate.has(videoKey(video));
// Another search for the video's own subtitle times than src/ruler.js: for tests.
let rulerSearch = null;
export const useRuler = (find) => {
  rulerSearch = find;
};

// ---- the words inside the video (v0.21-M2) --------------------------------

// Read from the copy being played (src/builtin.js) once a play has its
// subtitle and nothing else runs, one title at a time. Kept in logs/builtin
// (never public, never logged), one file per copy and language.
const TEXT_CODECS = new Set(['S_TEXT/UTF8', 'S_TEXT/ASS', 'S_TEXT/SSA', 'S_TEXT/WEBVTT']);
const TEXT_TRIES = 3;
// A player asks for a subtitle more than once in one play.
const NEXT_PLAY_MS = 30 * 60 * 1000;
const TEXT_FILES = 60;
const TEXT_FILE = /^[0-9a-f]{32}\.(en|zh)\.json$/;
const textDir = () => path.join(config.logsDir, 'builtin');
const textFile = (video, filename, size, lang) => path.join(textDir(), `${createHash('sha256').update(`${videoKey(video)}|${filename || ''}|${size || ''}`).digest('hex').slice(0, 32)}.${lang}.json`);
const readJson = (file) => readFile(file, 'utf8').then(JSON.parse).catch(() => null);

async function keepText(file, state) {
  await mkdir(textDir(), { recursive: true });
  await writeJson(file, state);
  const others = (await readdir(textDir())).filter((f) => TEXT_FILE.test(f) && f !== path.basename(file));
  if (others.length < TEXT_FILES) return;
  const aged = await Promise.all(others.map(async (f) => ({ f, at: (await stat(path.join(textDir(), f)).catch(() => null))?.mtimeMs ?? 0 })));
  for (const { f } of aged.sort((a, b) => a.at - b.at).slice(0, others.length + 1 - TEXT_FILES)) await rm(path.join(textDir(), f), { force: true });
}

// What can be used of what was read for this copy: { en?, zh? }, or null.
async function storedText(video, filename, size) {
  const out = {};
  for (const lang of ['en', 'zh']) {
    const file = textFile(video, filename, size, lang);
    const state = await readJson(file);
    if (!state?.usable || !state.cues?.length) continue;
    out[lang] = { cues: state.cues, ...(state.signs ? { signs: state.signs } : {}) };
    const now = new Date();
    await utimes(file, now, now).catch(() => {});
  }
  return out.en || out.zh ? out : null;
}

// The player does not always send the size (the subtitle link has none): the
// one saved with the result then.
const sizeOf = async (key, file) => file.videoSize || (await readJson(metaPath(key)))?.videoSize || null;

// Another reader than src/ruler.js, and options for readText: for tests.
let textReader = readerFor;
let textOptions = {};
let nextPlayMs = NEXT_PLAY_MS;
export const useReader = (make, { nextPlay = NEXT_PLAY_MS, ...options } = {}) => {
  textReader = make || readerFor;
  nextPlayMs = nextPlay;
  textOptions = options;
};

// The ruler a search found (or the promise of it), kept for the reading after it.
const searchRulers = new Map(); // key -> Promise
const rulerFinder = () => rulerSearch || (config.aiostreamsUrl ? rulerOfCopy : null);
function keepingRuler(key, find) {
  return (...args) => {
    const found = Promise.resolve(find(...args));
    searchRulers.delete(key);
    searchRulers.set(key, found.catch(() => null));
    while (searchRulers.size > 10) searchRulers.delete(searchRulers.keys().next().value);
    return found;
  };
}

// One language of the copy: { cues } when it can be used, else null. An
// unfinished read goes on at a later play.
// `open.more` is set when a later play may still read more of it.
async function sideText(lang, ruler, video, filename, size, log, open = {}) {
  const tracks = ruler.tracks.filter((t) => t.lang === lang && t.kind === 'text' && !t.forced && TEXT_CODECS.has(t.codec));
  const track = chooseTrack(tracks, video, ruler.durationMs);
  if (!track) return null;
  const file = textFile(video, filename, size, lang);
  let state = (await readJson(file)) || { tries: 0 };
  const done = state.usable || state.complete || state.never;
  const canRead = textReader !== readerFor || Boolean(ruler.copy);
  if (!done && canRead && state.tries < TEXT_TRIES && Date.now() - (state.triedAt || 0) >= nextPlayMs) {
    // Counted first, so that a read a restart cuts off counts too.
    state = { ...state, tries: state.tries + 1, triedAt: Date.now() };
    await keepText(file, state);
    let read = textReader(ruler);
    let requests = 0;
    let failed = 0;
    // A reader stops for good after a refusal; readText waits and asks again.
    const gentle = async (offset, length) => {
      await nothingRuns(); // a search that starts meanwhile goes first
      requests++;
      try {
        return await read(offset, length);
      } catch (e) {
        failed++;
        read = textReader(ruler);
        throw e;
      }
    };
    const started = Date.now();
    const got = await readText(gentle, track, { ...textOptions, have: state.cues || [], haveRaw: state.raw || [], log: (l) => log(`${labelOf(video, filename)} ${l}`) });
    const total = track.events.length;
    state = {
      ...state,
      cues: got.cues,
      signs: got.signs,
      raw: got.raw,
      missing: got.missing,
      // Every line was tried, but some requests failed: worth another try.
      complete: got.complete && (!failed || usable(got, track)),
      usable: usable(got, track),
      // Nothing read though nothing was refused: times this reader can't use.
      never: !got.complete && !failed && !got.cues.length && got.missing === total,
    };
    await keepText(file, state);
    log(`${labelOf(video, filename)} built-in text: ${lang} track ${track.n} (${track.codec}), ${total - got.missing} of ${total} lines, ${Math.round((Date.now() - started) / 1000)} s, ${requests} requests${state.usable ? '' : ', not used'}`);
  }
  if (!(state.usable || state.complete || state.never || state.tries >= TEXT_TRIES)) open.more = true;
  return state.usable ? state : null;
}

async function useText(key, video, filename, log, file) {
  await nothingRuns();
  const pending = searchRulers.get(key);
  searchRulers.delete(key);
  const meta = await readJson(metaPath(key));
  // Only the times of the very copy played say that its words can be read.
  if (heldBack(video) || meta?.timing?.ruler !== 'own' || !(await exists(srtPath(key)))) return;
  const size = await sizeOf(key, file);
  // Everything this copy holds was read (or tried) already: not looked up again.
  // Each new build clears the note: words dropped from storage meanwhile are
  // read once more.
  if (meta.textChecked !== undefined && meta.textChecked === (size || null)) return;
  // Noted without a new date: the date says when the subtitle was built.
  const checked = async () => {
    const now = await readJson(metaPath(key));
    if (now) await writeJson(metaPath(key), { ...now, textChecked: size || null });
  };
  const open = {};
  const ruler = pending
    ? await pending
    : await rulerFinder()(video, { filename: filename || null, videoSize: size, log: (l) => log(`${labelOf(video, filename)} ${l}`), budgetMs: 30_000 });
  if (ruler?.source !== 'own' || !ruler.tracks) return;
  const zh = await sideText('zh', ruler, video, filename, size, log, open);
  // Chinese with English in it needs no more; without Chinese, English is only
  // of use when no downloaded file fits the video.
  if (zh ? classify(zh.cues.map((c) => ({ ...c }))).lang !== 'bilingual' : meta.englishFits !== true) {
    await sideText('en', ruler, video, filename, size, log, open);
  }
  const text = await storedText(video, filename, size);
  if (!text) {
    if (!open.more) await checked();
    return;
  }
  const sides = Object.keys(text).sort().join('+');
  await nothingRuns();
  // Built with these already (or tried).
  const saved = await readJson(metaPath(key));
  if (!saved || saved.text === sides) {
    if (saved && !open.more) await checked();
    return;
  }
  const job = refreshIfStale(video, filename, log, { ...file, videoSize: size }, Promise.resolve({ rebuild: true, ruler }));
  if (!job) return;
  await job;
  if (await exists(srtPath(key))) {
    await writeMeta(key, { text: sides });
    if (!open.more) await checked();
  }
}

const textQueued = new Set();
let textChain = Promise.resolve();
function queueText(video, filename, log, file) {
  const key = jobKey(video, filename);
  if (textQueued.has(key) || !rulerFinder()) return;
  textQueued.add(key);
  textChain = textChain
    .then(() => useText(key, video, filename, log, file))
    // Only the kind of error: a message could hold an address.
    .catch((e) => log(`${labelOf(video, filename)} built-in text: failed (${e?.code || e?.name || 'error'})`))
    .finally(() => textQueued.delete(key));
}
// For tests: resolves when no reading is under way or waiting.
export const textSettled = () => textChain;

// `file`: { videoHash, videoSize } of the video, when the player sent them.
// `extra`: more run() options (a prefetch passes translate: false).
// `seen` collects what the weekly report needs from the log (see report.js).
const runPipeline = async (video, filename, log, file = {}, extra = {}, seen = {}, never = false) => {
  const prefix = labelOf(video, filename);
  const key = jobKey(video, filename);
  const noTranslate = never || heldBack(video);
  const runLog = (l) => {
    l.split('\n').forEach((x) => watchLine(seen, x));
    log(l.split('\n').map((x) => `${prefix} ${x}`).join('\n'));
  };
  // The YouTube dramas: Chinese from the saved track (src/youtube.js).
  if (isYouTube(video)) {
    const result = await runYouTube({ ...video, log: runLog, soundTags: extra.soundTags, translate: !noTranslate && extra.translate !== false });
    if (noTranslate && !result.srt) {
      const e = new Error('no English subtitle found, and this title is never translated');
      e.untranslated = true;
      throw e;
    }
    return result;
  }
  // Asked first: it is about exactly this file, a fitting size is not.
  const real = (await askRealName(video, filename, (l) => log(`${prefix} ${l}`))) || (await realNameOf(video, filename, file.videoSize));
  if (real) log(`${prefix} scrambled file name; matched as ${real}`);
  const exclude = [...new Set([...(await bannedFor(video)), ...(extra.exclude || [])])];
  const videoSize = await sizeOf(key, file);
  const builtin = heldBack(video) || extra.cacheOnly ? null : await storedText(video, filename, videoSize);
  const find = rulerFinder();
  try {
    const result = await run({
      ...video,
      release: real || filename || null,
      // The ruler is looked up by the name the player has.
      filename: filename || null,
      ...(find ? { findRuler: keepingRuler(key, find) } : {}),
      ...(builtin ? { builtin } : {}),
      videoHash: file.videoHash || null,
      videoSize: file.videoSize || null,
      log: runLog,
      onTranslate: () => translating.add(key),
      ...extra,
      exclude,
      ...(noTranslate ? { translate: false } : {}),
    });
    // Not a finished "nothing exists": tried again after a short while.
    if (noTranslate && !result?.srt) {
      const e = new Error('no Chinese subtitle found, and this title is never translated');
      e.untranslated = result?.mode === 'would-translate';
      throw e;
    }
    return result && { ...result, matchedAs: real, videoSize: file.videoSize || null };
  } finally {
    translating.delete(key);
  }
};

// The finished result for the same movie or episode made for ANOTHER file
// name, as { file, srt, filename }, or null: the closest release name first,
// then the newest. Served while this file's own search runs (bin/server.js).
export async function otherResult(video, filename) {
  try {
    const wanted = videoKey(video);
    const named = (await realNameOf(video, filename)) || filename;
    const found = [];
    for (const name of await readdir(config.resultsDir)) {
      if (!name.endsWith('.meta.json')) continue;
      try {
        const meta = JSON.parse(await readFile(path.join(config.resultsDir, name), 'utf8'));
        // Older metas have no `video`; they are left out.
        if (meta.video !== wanted || (meta.filename || null) === (filename || null)) continue;
        // Sites number some shows differently: another episode title in the
        // file name means other dialogue (see checkEpisodeTitle, pipeline.js).
        if (isEpisode(video) && episodeTitlesMatch(episodeTitleOf(filename), episodeTitleOf(meta.filename)) === false) continue;
        const score = meta.filename ? (meta.filename === named ? 2 : releaseMatch(named, [meta.filename]).score) : 0;
        found.push({ key: name.slice(0, -'.meta.json'.length), filename: meta.filename || null, score, at: meta.at || 0 });
      } catch {}
    }
    found.sort((a, b) => b.score - a.score || b.at - a.at);
    for (const f of found) {
      try {
        const file = srtPath(f.key);
        return { file, srt: await readFile(file, 'utf8'), filename: f.filename };
      } catch {}
    }
  } catch {}
  return null;
}

// How often each key's result was saved by this run of the server, so a
// search for another subtitle notices that the main one was replaced meanwhile.
const builds = new Map();

async function save(key, result, video, filename) {
  await mkdir(config.resultsDir, { recursive: true });
  // What was second best belongs to the result being replaced.
  builds.set(key, (builds.get(key) || 0) + 1);
  await removeSubtitle(nextPath(key));
  await rm(nextFailPath(key), { force: true });
  if (result.altSrt) {
    await writeSigns(altPath(key), result.altSigns);
    await writeAtomic(altPath(key), result.altSrt);
  } else await removeSubtitle(altPath(key));
  await writeSigns(srtPath(key), result.signs);
  await writeAtomic(srtPath(key), result.srt);
  await writeMeta(key, { degraded: Boolean(result.degraded), mode: result.mode, zh: result.mode === 'translated' ? null : result.chosen?.id ?? null, zhHash: result.mode === 'translated' ? null : result.chosen?.hash ?? null, clean: !result.degraded, video: videoKey(video), filename: filename || null, matchedAs: result.matchedAs || null, timing: result.timing || null, text: result.builtin || null, textChecked: undefined, englishFits: result.englishFits ?? null, ...(result.videoSize ? { videoSize: result.videoSize } : {}) });
  await rm(failPath(key), { force: true });
  // The video's own words say nothing about which site's files suit the season.
  if (result.mode !== 'translated' && !isYouTube(video) && result.chosen?.provider !== 'builtin') await noteEpisode(video, result.chosen);
  return { ok: true, file: srtPath(key), altFile: result.altSrt ? altPath(key) : null, mode: result.mode };
}

// A failure that is searched again within minutes: something did not work, which
// is not the same as "no subtitle exists".
const isForNow = (f) => f.ttlMs <= RETRY_TTL_MS;
// Current state without starting anything: 'ready' | 'failed' | 'running' | 'none'.
// `own`: asked by the job for this key itself, which is in inFlight by then.
export async function status(key, { own = false } = {}) {
  try {
    await stat(srtPath(key));
    return { state: 'ready', file: srtPath(key), altFile: (await exists(altPath(key))) ? altPath(key) : null };
  } catch {}
  if (!own && inFlight.has(key)) return { state: 'running' };
  try {
    const f = JSON.parse(await readFile(failPath(key), 'utf8'));
    const left = (f.ttlMs ?? FAIL_TTL_MS) - (Date.now() - f.at);
    if (left > 0) return { state: 'failed', error: f.error, retryInMs: left, forNow: isForNow(f) };
  } catch {}
  return { state: 'none' };
}

// Real searches under way, noted in logs/searching.json so a restart does not
// lose them (see resumeSearches).
// `kind: 'next'` is a search for another subtitle; without one, the main search.
const searching = new Map(); // noteId -> note
const noteId = (kind, key) => `${kind === 'next' ? 'next' : 'main'}:${key}`;
const notesFile = () => path.join(config.logsDir, 'searching.json');
// Reads and writes of the file happen one after another.
let notesQueue = Promise.resolve();
const writeNotes = () => {
  notesQueue = notesQueue
    .then(async () => {
      await mkdir(config.logsDir, { recursive: true });
      await writeAtomic(notesFile(), JSON.stringify([...searching.values()]));
    })
    .catch(() => {});
  return notesQueue;
};

const RESUME_MAX_AGE_MS = 30 * 60 * 1000;
const RESUME_MAX = 5;

// Called once on start, before any request: the searches the last run did not
// finish are started again. Each only once, so a crash cannot loop.
export function resumeSearches(log = console.log) {
  const jobs = [];
  notesQueue = notesQueue.then(async () => {
    let notes;
    try {
      notes = JSON.parse(await readFile(notesFile(), 'utf8'));
    } catch {
      notes = []; // no file, or a broken one
    }
    if (!Array.isArray(notes)) notes = [];
    const left = notes
      .filter((n) => (/^tt\d+$/.test(n?.video?.imdbId) || YOUTUBE_ID.test(n?.video?.imdbId)) && !n.resumed && Date.now() - n.at < RESUME_MAX_AGE_MS)
      .sort((a, b) => b.at - a.at)
      .slice(0, RESUME_MAX);
    for (const n of left) {
      const key = jobKey(n.video, n.filename);
      if ((n.kind === 'next' ? nextInFlight : inFlight).has(key)) continue;
      searching.set(noteId(n.kind, key), { ...n, resumed: true });
      jobs.push(n);
    }
    // Main searches first: one for another subtitle waits for its main one.
    jobs.sort((a, b) => (a.kind === 'next') - (b.kind === 'next'));
  }).catch(() => {});
  // Rewritten with only those being resumed, marked as such, before they start.
  return writeNotes().then(() => {
    for (const n of jobs) {
      log(`${labelOf(n.video, n.filename)} resuming the search the last run did not finish`);
      const job = n.kind === 'next'
        ? ensureNext(n.video, n.filename, log, { resumed: true })
        : ensure(n.video, n.filename, log, { videoHash: n.videoHash, videoSize: n.videoSize }, { resumed: true, noTranslate: n.noTranslate });
      job.catch((e) => log(`${labelOf(n.video, n.filename)} resume failed: ${e.message}`));
    }
    return jobs.length;
  });
}

// Told of every search a player asks for (src/watch.js keeps the dates).
let playHook = null;
export const onPlay = (fn) => {
  playHook = fn;
};

// Start (or join) the pipeline for this movie/episode + release. Resolves when done.
// `prefetch: false` does not go on to the next episode; `resumed` and
// `noTranslate` are for resumeSearches. `quiet` is the search made for
// "try next": it never translates, and finding nothing only for that reason is
// not remembered. It is not noted either (the "next" note covers it).
export function ensure(video, filename, log = console.log, file = {}, opts = {}) {
  const { prefetch: goOn = true, resumed = false, noTranslate = false, quiet = false } = opts;
  const key = jobKey(video, filename);
  if (!quiet && !resumed) playHook?.(video, filename, file);
  const note = () => {
    searching.set(noteId('main', key), {
      video,
      filename: filename || null,
      videoHash: file.videoHash || null,
      videoSize: file.videoSize || null,
      at: Date.now(),
      resumed,
      noTranslate: noTranslate || heldBack(video),
    });
    return writeNotes();
  };
  const unnote = () => (searching.delete(noteId('main', key)) ? writeNotes() : null);
  const running = inFlight.get(key);
  if (running) {
    if (quiet || !running.quiet) return running;
    // A normal request joining a quiet search: searched again, with
    // translation, if that was all that was missing.
    note();
    return running.then(async (r) => {
      if (r.untranslated) return ensure(video, filename, log, file, opts);
      await unnote();
      return r;
    });
  }
  // A saved result is rebuilt once this job is out of inFlight (refreshIfStale
  // leaves a key that is in there alone).
  let stale = false;
  let played = false; // a subtitle is there for a viewer
  const job = (async () => {
    const s = await status(key, { own: true });
    if (s.state === 'ready') {
      stale = true;
      played = true;
      if (goOn) prefetchNext(video, filename, log);
      return { ok: true, file: s.file, altFile: s.altFile };
    }
    if (s.state === 'failed') return { ok: false, error: s.error, retryInMs: s.retryInMs, forNow: s.forNow };
    // No saved track: nothing to search, and no failure to remember.
    if (isYouTube(video) && !(await hasTrack(video, log))) return { ok: false, error: 'no saved track', retryInMs: 3600000 };
    if (!quiet) note();
    // A background search of this very title is running (a prefetch, or one
    // for a better subtitle): its result may be enough.
    const background = [prefetch, upgrading].find((b) => b?.key === key);
    if (background) {
      asking++;
      try {
        await background.job;
        const after = await status(key);
        if (after.state === 'ready') {
          played = true;
          return { ok: true, file: after.file, altFile: after.altFile };
        }
      } finally {
        asking--;
        wake();
      }
    }
    await slot();
    const seen = {};
    try {
      // "Try next" (quiet) keeps waiting for everything.
      const result = await runPipeline(video, filename, log, file, { mayLeave: !quiet }, seen, noTranslate || quiet);
      const saved = await save(key, result, video, filename);
      // Built without the slowest, or before the ruler came: marked for an early
      // rebuild in case the follow-up is lost (a restart).
      // Not `clean` either: the follow-up may replace it even if another site
      // fails meanwhile. `failed`: something did fail on the way.
      if (result.late) await writeMeta(key, { degraded: true, clean: false, failed: Boolean(result.degraded) });
      await recordJob(video, filename, { result, seen });
      if (result.late) refreshIfStale(video, filename, log, file, result.late);
      if (goOn) prefetchNext(video, filename, log);
      played = true;
      return saved;
    } catch (e) {
      if (quiet && e.untranslated) return { ok: false, untranslated: true, error: e.message };
      await recordJob(video, filename, { error: e, seen });
      log(`${labelOf(video, filename)} failed: ${e.message}`);
      // Only a clean "no subtitles exist" is worth remembering for hours.
      const ttlMs = e.code === 'NO_SUBTITLES' && !e.transient ? FAIL_TTL_MS : await retryTtl(key, e);
      // A disk that is full or read-only must not turn this into a crash.
      try {
        await mkdir(config.resultsDir, { recursive: true });
        await writeJson(failPath(key), { at: Date.now(), error: e.message, ttlMs });
      } catch (w) {
        log(`${labelOf(video, filename)}: the failure could not be saved: ${w.message}`);
      }
      return { ok: false, error: e.message, retryInMs: ttlMs, forNow: isForNow({ ttlMs }) };
    } finally {
      release();
    }
  })().finally(async () => {
    // A quiet search leaves alone the note of a request that joined it.
    if (!quiet) await unnote();
    inFlight.delete(key);
    if (stale) refreshIfStale(video, filename, log, file)?.catch((e) => log(`${labelOf(video, filename)} rebuild failed: ${e.message}`));
    if (played && !quiet && !noTranslate && !isYouTube(video) && !heldBack(video)) queueText(video, filename, log, file);
  });
  job.quiet = quiet;
  inFlight.set(key, job);
  return job;
}

const nextInFlight = new Map(); // key -> Promise<{ok, file?, again?}>

// The second best subtitle for this file, for a viewer who finds the first one
// wrong: the same search without the Chinese file the saved result used, never
// machine-translated, saved beside it. { ok: false } when there is none;
// { ok: false, again: true } when the main result was replaced meanwhile.
export function ensureNext(video, filename, log = console.log, { resumed = false } = {}) {
  // A YouTube episode has one Chinese track: no other subtitle to offer.
  if (isYouTube(video)) return Promise.resolve({ ok: false });
  const key = jobKey(video, filename);
  if (nextInFlight.has(key)) return nextInFlight.get(key);
  const job = searchNext(key, video, filename, log, resumed)
    .catch((e) => {
      log(`${labelOf(video, filename)} no other subtitle: ${e.message}`);
      return { ok: false };
    })
    .finally(async () => {
      if (searching.delete(noteId('next', key))) await writeNotes();
      nextInFlight.delete(key);
    });
  nextInFlight.set(key, job);
  return job;
}

// Remembered like other failures: hours when it is certain, minutes when not.
async function noNext(key, transient) {
  await mkdir(config.resultsDir, { recursive: true });
  await writeJson(nextFailPath(key), { at: Date.now(), ttlMs: transient ? RETRY_TTL_MS : FAIL_TTL_MS });
  return { ok: false };
}

async function searchNext(key, video, filename, log, resumed) {
  if (await exists(nextPath(key))) {
    await touch(key);
    return { ok: true, file: nextPath(key) };
  }
  try {
    const f = JSON.parse(await readFile(nextFailPath(key), 'utf8'));
    if (Date.now() - f.at < f.ttlMs) return { ok: false };
  } catch {}
  searching.set(noteId('next', key), { kind: 'next', video, filename: filename || null, at: Date.now(), resumed });
  writeNotes();
  // The main result first: whatever is building it now, or a search for it.
  await inFlight.get(key);
  // A rebuild still waiting for its turn waits for this search, not the other
  // way round.
  if (started.has(key) || upgrading?.key === key) await refreshing.get(key);
  if (prefetch?.key === key) await prefetch.job;
  if ((await status(key)).state !== 'ready') {
    const main = await ensure(video, filename, log, {}, { prefetch: false, quiet: true });
    // Nothing without a translation: asked again after a short while.
    if (main.untranslated) return noNext(key, true);
    if (!main.ok) return { ok: false };
  }
  await slot();
  try {
    const build = builds.get(key);
    let meta = {};
    try {
      meta = JSON.parse(await readFile(metaPath(key), 'utf8'));
    } catch {}
    if (meta.mode === 'translated') return await noNext(key, false);
    let { zh, zhHash } = meta;
    const quiet = { translate: false };
    if (!zh) {
      // Saved before the file used was recorded. Searched again from the
      // download cache only: if that gives the very same subtitle, its file
      // is the one; otherwise it is not known and nothing is offered.
      const old = await readFile(srtPath(key), 'utf8');
      const replay = (extra) => runPipeline(video, filename, log, {}, { ...quiet, cacheOnly: true, ...extra });
      let again = await replay({});
      // Results that old were made before lines were kept on screen longer, and
      // some without sound tags.
      if (again?.srt !== old && config.easyReading) again = await replay({ easyReading: false });
      if (again?.srt !== old && config.soundTags) again = await replay({ soundTags: false, easyReading: false });
      if (!again?.srt || again.srt !== old) {
        log(`${labelOf(video, filename)} no other subtitle: which file the saved one used is not known`);
        return await noNext(key, Boolean(again?.trouble?.length));
      }
      ({ id: zh, hash: zhHash } = again.chosen);
    }
    log(`${labelOf(video, filename)} viewer asked for another subtitle than ${zh}`);
    const seen = {};
    const result = await runPipeline(video, filename, log, {}, { ...quiet, exclude: [zh, zhHash].filter(Boolean) }, seen);
    if (!result?.srt || result.mode === 'would-translate') return await noNext(key, Boolean(result?.trouble?.length));
    // Made for a result that has been replaced: not kept.
    if (builds.get(key) !== build) return { ok: false, again: true };
    await writeSigns(nextPath(key), result.signs);
    await writeAtomic(nextPath(key), result.srt);
    if (builds.get(key) !== build) {
      await removeSubtitle(nextPath(key));
      return { ok: false, again: true };
    }
    await recordJob(video, filename, { result, seen, another: zh });
    return { ok: true, file: nextPath(key) };
  } catch (e) {
    log(`${labelOf(video, filename)} no other subtitle: ${e.message}`);
    return await noNext(key, e.code !== 'NO_SUBTITLES' || Boolean(e.transient));
  } finally {
    release();
  }
}

// Resolves when no search a viewer asked for is running (bin/server.js waits
// for this before it stops). null when none is.
export function searchesSettled() {
  if (!inFlight.size && !nextInFlight.size) return null;
  return (async () => {
    while (inFlight.size || nextInFlight.size) await Promise.allSettled([...inFlight.values(), ...nextInFlight.values()]);
    await notesQueue;
  })();
}

// Why a rebuild's result must not replace the saved subtitle, or null.
// `saved.mode` is unknown for results saved before it was recorded.
function whyKeep(result, saved) {
  if (!result?.srt || result.mode === 'would-translate') return 'the rebuild found nothing without a machine translation';
  if (RANK[result.mode] < RANK[saved.mode]) return `the new one is ${result.mode}, the saved one ${saved.mode}`;
  // A better kind of subtitle still replaces it.
  if (saved.timing?.ok && !result.timing?.ok && !(RANK[result.mode] > RANK[saved.mode])) return "the saved one is right on the video's own times, the new one is not known to be";
  if (saved.clean && result.degraded) return 'something failed while building the new one';
  return null;
}

// Rebuild a saved subtitle in the background if it is old enough. The saved
// one keeps being served meanwhile, and stays if the rebuild fails or is worse
// (see whyKeep). A rebuild never machine-translates, except for a YouTube drama
// that has no English yet. Returns a promise for
// "was it rebuilt", or null when a rebuild is already under way.
// Keys whose follow-up is still to come: what they serve now may change within a
// minute, so players are told not to keep it.
const followUps = new Set();
export const stillImproving = (video, filename) => followUps.has(jobKey(video, filename));

// `after`: the follow-up of a search that left something behind (pipeline.js):
// rebuilt whatever its age, as soon as this promise resolves. When it resolves
// to { rebuild: false }, nothing is searched: the timing is written, and `srt`
// (a translation corrected to the video's times) replaces the saved subtitle. A
// translation has no alt file (save() removed any). Its `ruler` is used by the
// rebuild.
export function refreshIfStale(video, filename, log = console.log, file = {}, after = null) {
  const key = jobKey(video, filename);
  // The follow-up is asked for by the job still in flight.
  if (refreshing.has(key) || (!after && inFlight.has(key))) return null;
  // The viewer rejected the result and asked for another one: a follow-up would
  // take that one away, and could bring the rejected file back.
  const rejected = async () => Boolean(after) && (nextInFlight.has(key) || exists(nextPath(key)));
  if (after) followUps.add(key);
  const build = builds.get(key);
  const job = (async () => {
    const left = await after;
    if (left?.rebuild === false) {
      // Replaced meanwhile: the timing would be another file's.
      if (builds.get(key) === build) {
        const meta = await readFile(metaPath(key), 'utf8').then(JSON.parse).catch(() => null);
        // Only the mark set for this follow-up is taken back.
        const degraded = Boolean(meta?.failed);
        try {
          if (left.srt) {
            const tmp = `${srtPath(key)}.late.tmp`;
            await writeFile(tmp, left.srt, 'utf8');
            // Looked at again: a save may have come while it was written.
            if (builds.get(key) !== build) {
              await rm(tmp, { force: true });
              return false;
            }
            await writeSigns(srtPath(key), left.signs);
            await rename(tmp, srtPath(key));
            log(`${labelOf(video, filename)} saved subtitle moved to the video's own times`);
          }
          if (meta) await writeMeta(key, { timing: left.timing, degraded, clean: !degraded });
        } catch (e) {
          log(`${labelOf(video, filename)} the late timing could not be saved: ${e.code || e.name}`);
        }
      }
      return false;
    }
    if (await rejected()) return false;
    // What the ruler said about the saved subtitle, kept when it stays.
    const measured = left?.timing ? { timing: left.timing } : {};
    let builtAt;
    let degraded = false;
    let mode;
    let clean;
    let matchedAs = null;
    let zh;
    let zhHash;
    let timing;
    try {
      ({ at: builtAt, degraded = false, mode, clean, matchedAs = null, zh, zhHash, timing } = JSON.parse(await readFile(metaPath(key), 'utf8')));
    } catch {
      // Saved before build details were recorded: go by the file's date.
      try {
        builtAt = (await stat(srtPath(key))).mtimeMs;
      } catch {
        return false;
      }
    }
    // A scrambled file name whose real one became known since: matched again now.
    const real = (await askRealName(video, filename, (l) => log(`${labelOf(video, filename)} ${l}`))) || (await realNameOf(video, filename, file.videoSize));
    const learned = Boolean(real) && real !== matchedAs;
    if (!after && !learned && Date.now() - builtAt < (degraded ? REFRESH_DEGRADED_AFTER_MS : REFRESH_AFTER_MS)) return false;
    // Older meta files have no `clean`: not degraded means it was.
    clean ??= !degraded;
    // The saved one uses a file reported as wrong: anything else beats it.
    const banned = await bannedFor(video);
    const reported = banned.includes(zh) || banned.includes(zhHash);
    await rebuildTurn(key);
    const seen = {};
    try {
      // A YouTube drama saved without English: its translation failed or was over
      // the limit when it was asked for, so this play may try it once more.
      const noEnglish = isYouTube(video) && mode === 'chinese-only';
      const found = left?.ruler !== undefined ? { ruler: left.ruler } : {};
      const result = await runPipeline(video, filename, log, file, noEnglish ? found : { translate: false, ...found }, seen);
      const why = whyKeep(result, reported || noEnglish ? {} : { mode, clean, timing: measured.timing ?? timing });
      if (why) {
        if (result?.mode !== 'would-translate') await recordJob(video, filename, { result, seen });
        log(`${labelOf(video, filename)} keeping the saved subtitle: ${why}`);
        // Tried again soon; mode and clean still describe the saved one.
        await writeMeta(key, { degraded: true, mode, clean, matchedAs: real || matchedAs, ...measured });
        await touch(key);
        return false;
      }
      if (await rejected()) return false;
      await save(key, result, video, filename);
      await recordJob(video, filename, { result, seen });
      log(`${labelOf(video, filename)} saved subtitle rebuilt`);
      return true;
    } catch (e) {
      await recordJob(video, filename, { error: e, seen });
      log(`${labelOf(video, filename)} rebuild failed, keeping the saved subtitle: ${e.message}`);
      // Note the attempt so it isn't repeated on every play.
      const again = e.code !== 'NO_SUBTITLES' || Boolean(e.transient);
      await writeMeta(key, { degraded: again, mode, clean, matchedAs: real || matchedAs, ...measured }).catch(() => {});
      await touch(key);
      return false;
    } finally {
      endRebuild(key);
    }
  })().finally(() => {
    refreshing.delete(key);
    if (after) followUps.delete(key);
  });
  refreshing.set(key, job);
  return job;
}

// The saved result for one file name: what was built and its subtitle, or null.
export async function savedResult(video, filename) {
  const key = jobKey(video, filename);
  try {
    const srt = await readFile(srtPath(key), 'utf8');
    let meta = {};
    try {
      meta = JSON.parse(await readFile(metaPath(key), 'utf8'));
    } catch {}
    return { ...meta, srt };
  } catch {
    return null;
  }
}

// Every saved result of a title, under any file name.
async function savedFor(video) {
  const found = [];
  let names = [];
  try {
    names = await readdir(config.resultsDir);
  } catch {}
  for (const name of names) {
    if (!name.endsWith('.meta.json')) continue;
    try {
      const meta = JSON.parse(await readFile(path.join(config.resultsDir, name), 'utf8'));
      const key = name.slice(0, -'.meta.json'.length);
      if (meta.video === videoKey(video) && key === jobKey(video, meta.filename) && (await exists(srtPath(key)))) found.push({ key, meta });
    } catch {}
  }
  return found;
}

// One saved result built again with today's verdicts, never translating. The
// old one stays when nothing else is found.
async function rebuildOne(key, video, filename, log) {
  await rebuildTurn(key);
  const seen = {};
  try {
    const result = await runPipeline(video, filename, log, {}, { translate: false }, seen);
    if (!result?.srt || result.mode === 'would-translate') {
      log(`${labelOf(video, filename)} keeping the saved subtitle: nothing else found`);
      await writeMeta(key, { degraded: true });
      return;
    }
    await save(key, result, video, filename);
    await recordJob(video, filename, { result, seen });
    log(`${labelOf(video, filename)} saved subtitle rebuilt`);
  } catch (e) {
    log(`${labelOf(video, filename)} keeping the saved subtitle: ${e.message}`);
    await writeMeta(key, { degraded: true }).catch(() => {});
  } finally {
    endRebuild(key);
  }
}

const rebuilding = new Map(); // videoKey -> Promise
export const isRebuilding = (video) => rebuilding.has(videoKey(video));
// For tests: resolves when the rebuilds asked for by the status page have ended.
export const rebuildsSettled = () => Promise.all(rebuilding.values());

// Rebuilds, in the background, the saved results of a title that `wanted` picks.
// Searches already under way started before the change, so they end first.
function rebuildTitle(video, wanted, log) {
  const vk = videoKey(video);
  const before = [...inFlight.values(), ...refreshing.values(), prefetch?.job, rebuilding.get(vk)];
  const job = (async () => {
    await Promise.allSettled(before);
    for (const { key, meta } of await savedFor(video)) {
      // A "try next" file may have been made from the reported one.
      await removeSubtitle(nextPath(key));
      await rm(nextFailPath(key), { force: true });
      if (!wanted(key, meta)) continue;
      await refreshing.get(key);
      const one = rebuildOne(key, video, meta.filename, log).finally(() => refreshing.delete(key));
      refreshing.set(key, one);
      await one;
    }
  })()
    .catch((e) => log(`${labelOf(video)} rebuild failed: ${e.message}`))
    .finally(() => {
      if (rebuilding.get(vk) === job) rebuilding.delete(vk);
    });
  rebuilding.set(vk, job);
}

// "This one was wrong": `zh` is the Chinese file the viewer got for this file
// name. Resolves once that is recorded; the rebuild goes on in the background.
export async function reportBad(video, filename, zh, log = console.log) {
  const reported = jobKey(video, filename);
  const hash = (await savedFor(video)).find(({ meta }) => meta.zh === zh && meta.zhHash)?.meta.zhHash ?? null;
  await changeVerdicts(video, (list) => [...list.filter((v) => v.id !== zh), { id: zh, hash, at: Date.now() }]);
  log(`${labelOf(video, filename)} viewer reported ${zh} as wrong`);
  // Saved before the file used was recorded: the reported name is rebuilt too.
  rebuildTitle(video, (key, meta) => meta.zh === zh || (Boolean(hash) && meta.zhHash === hash) || (key === reported && meta.zh === undefined), log);
}

export async function undoReport(video, zh, log = console.log) {
  let gone = null;
  await changeVerdicts(video, (list) => {
    gone = list.find((v) => v.id === zh) || null;
    return list.filter((v) => v.id !== zh);
  });
  if (!gone) return;
  log(`${labelOf(video)} report of ${zh} undone`);
  rebuildTitle(video, (key, meta) => meta.zh !== zh, log);
}

// Next-episode prefetch (v0.9-M4). When a real request finishes an episode
// with a result (or plays a saved one), the next episode is searched in the
// background so it is ready when it starts. Its release file name is guessed
// from this one's (nextEpisodeFilename in src/episode.js). Rules:
// - one prefetch at a time across the server; others are dropped;
// - it starts only when no real job or rebuild is running or waiting and takes
//   no job slot, so a real request never waits for it;
// - it never machine-translates: with no Chinese it saves nothing (no result,
//   no failure note), so a real request later takes the normal path;
// - only real requests start one (a prefetch never starts another).
let prefetch = null; // { key, job } while one is under way

// Returns the prefetch's promise (true when a result was saved), or null when
// none was started.
export function prefetchNext(video, filename, log = console.log) {
  if (!config.prefetchNextEpisode || !isEpisode(video) || neverTranslate.has(videoKey(video)) || prefetch) return null;
  const state = { key: null, job: null };
  prefetch = state;
  state.job = (async () => {
    const tag = `[${videoLabel(video)}] prefetch:`;
    try {
      // A YouTube drama's next episode comes from its own saved tracks.
      const youtube = isYouTube(video);
      const next = youtube ? await nextTrack(video) : nextEpisodeOf(video, (await seriesMeta(video.imdbId, () => {})).seasonEpisodeCounts);
      if (!next) {
        log(`${tag} no next episode ${youtube ? 'among the saved tracks' : 'known to Cinemeta'}, nothing to prefetch`);
        return false;
      }
      const name = youtube ? null : nextEpisodeFilename(filename, video, next);
      const key = jobKey(next, name);
      const taken = async () => inFlight.has(key) || (await status(key)).state !== 'none';
      if (await taken()) return false;
      await idle();
      if (await taken()) return false;
      state.key = key;
      log(`${tag} searching ${videoLabel(next)}${name ? ` (${name})` : ''} in the background`);
      const result = await runPipeline(next, name, (l) => log(l.replace(/^\[/gm, '[prefetch ')), {}, { translate: false, askNames: true, rulerWaitMs: RULER_WAIT_MS });
      if (!result?.srt || result.mode === 'would-translate') {
        log(`${tag} ${videoLabel(next)} has no ${youtube ? 'fitting English' : 'Chinese'} subtitle, nothing saved (no translation ahead of time)`);
        return false;
      }
      await save(key, result, next, name);
      // A viewer may join a prefetch, so it does not wait for the ruler longer
      // than a viewer's own search does (rulerWaitMs above).
      if (result.late) {
        await writeMeta(key, { degraded: true, clean: false, failed: Boolean(result.degraded) });
        refreshIfStale(next, name, log, {}, result.late);
      }
      log(`${tag} ${videoLabel(next)} ready`);
      return true;
    } catch (e) {
      log(`${tag} nothing saved for the next episode: ${e.message}`);
      return false;
    }
  })().finally(() => {
    prefetch = null;
  });
  return state.job;
}
// For tests: resolves when the prefetch under way (if any) has ended.
export const prefetchSettled = () => (prefetch ? prefetch.job : Promise.resolve(null));

// A title searched again for a better subtitle (src/watch.js), without
// machine translation. It starts only when nothing else runs, takes no job
// slot (a player's search never waits for another title), and replaces the
// saved result by the same rules as a rebuild. Returns null when the title was
// not searched, else { saved, mode, title, trouble }.
let upgrading = null; // { key, job } while one is under way

// The saved result's { mode, clean, timing }, or {} when there is none.
// `timing`: how it sits on the video's own subtitle times (null: not checked).
export async function savedMode(video, filename) {
  const key = jobKey(video, filename);
  if (!(await exists(srtPath(key)))) return {};
  try {
    const { mode, clean, degraded = false, timing = null } = JSON.parse(await readFile(metaPath(key), 'utf8'));
    return { mode, clean: clean ?? !degraded, timing };
  } catch {
    return { mode: 'unknown' };
  }
}

// Resolves when nothing at all is under way: no search, prefetch, rebuild or
// search for a better subtitle (the weekly timing check waits for this).
export async function nothingRuns() {
  while (prefetch || upgrading || running || waiting.length || rebuildRunning || inFlight.size || nextInFlight.size || refreshing.size) {
    await prefetch?.job;
    await upgrading?.job;
    await idle();
    await Promise.allSettled([...inFlight.values(), ...nextInFlight.values(), ...refreshing.values()]);
  }
}

export async function searchAgain(video, filename, log = console.log, file = {}) {
  const key = jobKey(video, filename);
  while (prefetch || upgrading || running || waiting.length || rebuildRunning) {
    await prefetch?.job;
    await upgrading?.job;
    await idle();
  }
  if (heldBack(video) || inFlight.has(key) || refreshing.has(key)) return null;
  const build = builds.get(key);
  const work = async () => {
    const seen = {};
    try {
      const result = await runPipeline(video, filename, log, file, { translate: false }, seen);
      const trouble = result?.trouble || [];
      const saved = await savedMode(video, filename);
      // Replaced while this search ran: not touched.
      if (builds.get(key) !== build || whyKeep(result, saved)) return { saved: false, trouble };
      await save(key, result, video, filename);
      await recordJob(video, filename, { result, seen });
      return { saved: true, mode: result.mode, title: seen.title || null, trouble };
    } catch (e) {
      if (e.code !== 'NO_SUBTITLES') log(`${labelOf(video, filename)} search for a better subtitle failed: ${e.message}`);
      return { saved: false, trouble: e.trouble?.length ? e.trouble : [String(e.message)] };
    }
  };
  const state = { key, job: null };
  upgrading = state;
  state.job = work().finally(() => {
    upgrading = null;
    refreshing.delete(key);
  });
  // A play meanwhile does not start a rebuild of the same title.
  refreshing.set(key, state.job.then((r) => r.saved));
  return state.job;
}
