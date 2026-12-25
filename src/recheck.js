import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { videoKey, videoLabel } from './episode.js';
import { jobKey, neverTranslate, nothingRuns } from './jobs.js';
import { rulerCues as cuesOfTrack } from './measure.js';
import { readRecords } from './report.js';
import { parse } from './subtitle.js';
import { notify as sendAlert } from './watch.js';

// Weekly timing check (v0.20-M5). Once a week, the saved subtitles played in
// the last 7 days (at most PER_RUN, one at a time, a minute apart, only while
// nothing else runs) are measured against the video's own subtitle times. One
// that is off is noted and handed to `redo`; the saved file is never changed
// here. Nothing is searched, downloaded from a subtitle site or translated by
// this file: `redo` does the searching (without machine translation), and what
// it saved is measured once more. Titles in `neverTranslate` are left out.
// logs/sync.json: { lastRun, results: the last KEEP measurements, newest last }.
const DAY_MS = 24 * 60 * 60 * 1000;
export const PLAYED_WITHIN_MS = 7 * DAY_MS;
export const PER_RUN = 20;
export const KEEP = 200;
export const APART_MS = 60 * 1000;
// A little under a week, so that an hourly check is not just too early.
const EVERY_MS = 7 * DAY_MS - 60 * 1000;
const OFF_MS = 500;
const OFF_POINTS = 2;
// As many points as `measure` needs before it calls a file fine.
const TRUSTED_POINTS = 3;
// Another title's subtitle leaves measure() a low share. On real files (server,
// 25 Dec 2026) files that belong had 0.86 and more, other titles' files 0.51 to
// 0.72, mostly with no point placed. Under this share, against a full ruler of
// the video itself, a file "does not match".
export const OTHER_TITLE_SHARE = 0.75;
const FULL_RULER_EVENTS = 100;
const CHECK_EVERY_MS = 60 * 60 * 1000;
// After a start: the searches a restart resumes get going first.
const FIRST_AFTER_MS = 10 * 60 * 1000;

const syncFile = () => path.join(config.logsDir, 'sync.json');

export async function readSync() {
  try {
    const s = JSON.parse(await readFile(syncFile(), 'utf8'));
    return { lastRun: s.lastRun || 0, results: Array.isArray(s.results) ? s.results : [] };
  } catch {
    return { lastRun: 0, results: [] };
  }
}

async function writeSync(state) {
  await mkdir(config.logsDir, { recursive: true });
  await writeFile(`${syncFile()}.tmp`, JSON.stringify(state));
  await rename(`${syncFile()}.tmp`, syncFile());
}

const savedSrt = (video, filename) => readFile(path.join(config.resultsDir, `${jobKey(video, filename)}.srt`), 'utf8').catch(() => null);

// Saved subtitles played lately (logs/watch.json, written by src/watch.js),
// the last played first.
async function played(now) {
  let items = {};
  try {
    items = JSON.parse(await readFile(path.join(config.logsDir, 'watch.json'), 'utf8')).items || {};
  } catch {}
  const recent = Object.values(items)
    .filter((i) => i?.video && now - i.playedAt <= PLAYED_WITHIN_MS)
    .sort((a, b) => b.playedAt - a.playedAt);
  const out = [];
  for (const item of recent) {
    if (out.length >= PER_RUN) break;
    if (neverTranslate.has(item.video.imdbId) || neverTranslate.has(videoKey(item.video))) continue;
    if ((await savedSrt(item.video, item.filename)) !== null) out.push(item);
  }
  return out;
}

const titleOf = (video, names) => {
  const pad = (n) => String(n).padStart(2, '0');
  const episode = video.season != null && video.episode != null ? ` S${pad(video.season)}E${pad(video.episode)}` : '';
  return names.has(video.imdbId) ? `${names.get(video.imdbId)}${episode}` : videoLabel(video);
};

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// One title: the measurement, or null when it could not be checked. `ruler`
// is the one found before, when the file is measured a second time.
async function check(item, { findRuler, measure, rulerCues, log }, ruler = null) {
  const { video, filename } = item;
  try {
    ruler ??= await findRuler(video, { filename, videoSize: item.videoSize, log });
    if (!ruler?.track) return null;
    // Read after the wait: it may have been rebuilt or deleted meanwhile.
    const srt = await savedSrt(video, filename);
    const cues = srt === null ? [] : parse(srt);
    if (!cues.length) return null;
    const m = await measure(rulerCues(ruler.track), cues);
    const trusted = m.points.filter((p) => Number.isFinite(p.offMs));
    const far = trusted.filter((p) => Math.abs(p.offMs) > OFF_MS);
    // Never from a sibling; 'none' means there was too little to measure.
    const low = ruler.source === 'own' && (ruler.track.events?.length ?? 0) >= FULL_RULER_EVENTS && m.method !== 'none' && m.share < OTHER_TITLE_SHARE;
    // A low share alone says it only when too few points could be placed; with
    // points off as well, it replaces the number of seconds.
    const mismatch = low && (trusted.length < TRUSTED_POINTS || far.length >= OFF_POINTS);
    const off = mismatch || far.length >= OFF_POINTS;
    if (!off && trusted.length < TRUSTED_POINTS) return null;
    const farMs = far.length >= OFF_POINTS ? Math.max(...far.map((p) => Math.abs(p.offMs))) : 0;
    return { ruler, mismatch, farMs, kept: { off, points: m.points, share: m.share, source: ruler.source } };
  } catch (e) {
    // Not the message: it may hold a private address.
    log(`weekly sync check: ${videoLabel(video)} could not be measured (${e.name})`);
    return null;
  }
}

// What was done about a file that is off, as the alert says it.
const REPLACED = 'replaced';
const NOTHING_BETTER = 'nothing better found';
const NOT_SEARCHED = 'not searched again';

async function redoAndMeasure(item, ruler, redo, options) {
  let r;
  try {
    r = await redo?.(item.video, item.filename, { videoHash: item.videoHash, videoSize: item.videoSize });
  } catch (e) {
    options.log(`weekly sync check: ${videoLabel(item.video)} could not be redone (${e.name})`);
    return NOT_SEARCHED;
  }
  // searchAgain answers null when it did not search.
  if (r === null) return NOT_SEARCHED;
  if (!r?.saved) return NOTHING_BETTER;
  const again = await check(item, options, ruler);
  return again && !again.kept.off ? REPLACED : NOTHING_BETTER;
}

// One line per title. With two files of one title: the larger offset, and
// "replaced" only when both were.
function addLine(lines, title, { mismatch, farMs }, done) {
  const old = lines.get(title);
  lines.set(title, {
    mismatch: mismatch || Boolean(old?.mismatch),
    farMs: Math.max(farMs, old?.farMs || 0),
    done: old && old.done !== REPLACED ? old.done : done,
  });
}
const lineText = ([title, { mismatch, farMs, done }]) =>
  `${title}: ${mismatch ? 'does not match the video' : `off by up to ${(farMs / 1000).toFixed(1)} s`}, ${done}`;

let running = false;

// Returns { checked, off, notChecked }, or null when it is not due (or already
// under way). `findRuler` and `measure` are those of src/ruler.js and
// src/measure.js; `redo(video, filename, { videoHash, videoSize })` gets each
// file that is off and answers like searchAgain in src/jobs.js; `notify` is
// (text, log); `now` is a clock; `idle` resolves when nothing else runs;
// `stopped` says the server is shutting down.
export async function runRecheck({ findRuler, measure, rulerCues = cuesOfTrack, redo, notify = sendAlert, now = Date.now, idle = nothingRuns, sleep = pause, log = () => {}, stopped = () => false }) {
  if (running) return null;
  running = true;
  try {
    const started = now();
    const state = await readSync();
    // A lastRun ahead of the clock was written while the clock was wrong.
    if (started - state.lastRun < EVERY_MS && started >= state.lastRun) return null;
    // Saved first, so a restart does not start the week again.
    state.lastRun = started;
    await writeSync(state);
    const names = new Map((await readRecords()).filter((r) => r.title).map((r) => [r.imdbId, r.title]));
    const done = { checked: 0, off: 0, notChecked: 0 };
    const lines = new Map(); // title -> what the alert says about it
    const options = { findRuler, measure, rulerCues, log };
    for (const [n, item] of (await played(started)).entries()) {
      if (stopped()) break;
      if (n) await sleep(APART_MS);
      await idle();
      if (stopped()) break;
      const result = await check(item, options);
      if (!result) {
        done.notChecked++;
        continue;
      }
      done.checked++;
      const title = titleOf(item.video, names);
      const at = now();
      state.results = [...state.results, { date: new Date(at).toLocaleString('sv-SE').slice(0, 10), title, ...result.kept }].slice(-KEEP);
      await writeSync(state);
      if (!result.kept.off) continue;
      done.off++;
      if (stopped()) break;
      addLine(lines, title, result, await redoAndMeasure(item, result.ruler, redo, options));
    }
    if (stopped()) return done;
    log(`weekly sync check: ${done.checked} checked, ${done.off} off, ${done.notChecked} not checked`);
    if (lines.size) await notify(['Subtitle timing is off', ...[...lines].map(lineText)].join('\n'), log);
    return done;
  } finally {
    running = false;
  }
}

// Checks every hour whether the week's run is due. `options`: see runRecheck.
// Returns { stop }, which also ends a run under way before its next title.
export function startRecheck({ firstAfterMs = FIRST_AFTER_MS, everyMs = CHECK_EVERY_MS, ...options }) {
  const log = options.log || (() => {});
  let ended = false;
  const tick = () => runRecheck({ ...options, stopped: () => ended }).catch((e) => log(`weekly sync check failed (${e.code || e.name})`));
  let interval = null;
  const first = setTimeout(() => {
    tick();
    interval = setInterval(tick, everyMs);
    interval.unref();
  }, firstAfterMs);
  first.unref();
  return {
    stop: () => {
      ended = true;
      clearTimeout(first);
      clearInterval(interval);
    },
  };
}
