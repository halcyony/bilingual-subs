import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { videoLabel } from './episode.js';
import { jobKey, prefetchSettled, rebuildsSettled, searchesSettled } from './jobs.js';
import { readRecords } from './report.js';
import { parse } from './subtitle.js';
import { notify as sendAlert } from './watch.js';

// Weekly timing check (v0.20-M5). Once a week, the saved subtitles played in
// the last 7 days (at most PER_RUN, one at a time, a minute apart, only while
// nothing else runs) are measured against the video's own subtitle times. One
// that is off is noted and handed to `redo`; the saved file is never changed
// here. Nothing is searched, downloaded from a subtitle site or translated.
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
    if ((await savedSrt(item.video, item.filename)) !== null) out.push(item);
  }
  return out;
}

const titleOf = (video, names) => {
  const pad = (n) => String(n).padStart(2, '0');
  const episode = video.season != null && video.episode != null ? ` S${pad(video.season)}E${pad(video.episode)}` : '';
  return names.has(video.imdbId) ? `${names.get(video.imdbId)}${episode}` : videoLabel(video);
};

// Resolves when no search, prefetch or rebuild asked for on the status page is
// running. TODO(lead): jobs.js does not export its own "nothing runs" wait, so
// background rebuilds and the daily search are not seen here.
async function quiet() {
  for (let s = searchesSettled(); s; s = searchesSettled()) await s;
  await prefetchSettled();
  await rebuildsSettled();
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// One title: the measurement, or null when it could not be checked.
async function check(item, { findRuler, measure, rulerCues, log }) {
  const { video, filename } = item;
  try {
    const ruler = await findRuler(video, { filename, videoSize: item.videoSize, log });
    if (!ruler?.track) return null;
    // Read after the wait: it may have been rebuilt or deleted meanwhile.
    const srt = await savedSrt(video, filename);
    const cues = srt === null ? [] : parse(srt);
    if (!cues.length) return null;
    const cuesOfRuler = (rulerCues ?? (await import('./measure.js')).rulerCues)(ruler.track);
    const m = await measure(cuesOfRuler, cues);
    const trusted = m.points.filter((p) => Number.isFinite(p.offMs));
    const far = trusted.filter((p) => Math.abs(p.offMs) > OFF_MS);
    const off = far.length >= OFF_POINTS;
    if (!off && trusted.length < TRUSTED_POINTS) return null;
    return { off, farMs: off ? Math.max(...far.map((p) => Math.abs(p.offMs))) : 0, points: m.points, share: m.share, source: ruler.source };
  } catch (e) {
    // Not the message: it may hold a private address.
    log(`weekly sync check: ${videoLabel(video)} could not be measured (${e.name})`);
    return null;
  }
}

let running = false;

// Returns { checked, off, notChecked }, or null when it is not due (or already
// under way). `findRuler` and `measure` are those of src/ruler.js and
// src/measure.js; `redo(video, filename)` gets each file that is off; `notify`
// is (text, log); `now` is a clock; `idle` resolves when nothing else runs.
export async function runRecheck({ findRuler, measure, rulerCues, redo, notify = sendAlert, now = Date.now, idle = quiet, sleep = pause, log = () => {} }) {
  if (running) return null;
  running = true;
  try {
    const started = now();
    const state = await readSync();
    if (started - state.lastRun < EVERY_MS) return null;
    // Saved first, so a restart does not start the week again.
    state.lastRun = started;
    await writeSync(state);
    const names = new Map((await readRecords()).filter((r) => r.title).map((r) => [r.imdbId, r.title]));
    const done = { checked: 0, off: 0, notChecked: 0 };
    const far = new Map(); // title -> how far off, ms
    for (const [n, item] of (await played(started)).entries()) {
      if (n) await sleep(APART_MS);
      await idle();
      const result = await check(item, { findRuler, measure, rulerCues, log });
      if (!result) {
        done.notChecked++;
        continue;
      }
      done.checked++;
      const title = titleOf(item.video, names);
      const at = now();
      const { farMs, ...kept } = result;
      state.results = [...state.results, { date: new Date(at).toLocaleString('sv-SE').slice(0, 10), title, ...kept }].slice(-KEEP);
      await writeSync(state);
      if (!result.off) continue;
      done.off++;
      far.set(title, Math.max(farMs, far.get(title) || 0));
      try {
        await redo?.(item.video, item.filename);
      } catch (e) {
        log(`weekly sync check: ${videoLabel(item.video)} could not be redone (${e.name})`);
      }
    }
    log(`weekly sync check: ${done.checked} checked, ${done.off} off, ${done.notChecked} not checked`);
    if (far.size) {
      const lines = [...far].map(([title, ms]) => `${title}: off by up to ${(ms / 1000).toFixed(1)} s`);
      await notify(['Subtitle timing is off', ...lines].join('\n'), log);
    }
    return done;
  } finally {
    running = false;
  }
}

// Checks every hour whether the week's run is due. `options`: see runRecheck.
// Returns { stop }.
export function startRecheck({ firstAfterMs = FIRST_AFTER_MS, everyMs = CHECK_EVERY_MS, ...options }) {
  const log = options.log || (() => {});
  const tick = () => runRecheck(options).catch((e) => log(`weekly sync check failed (${e.code || e.name})`));
  let interval = null;
  const first = setTimeout(() => {
    tick();
    interval = setInterval(tick, everyMs);
    interval.unref();
  }, firstAfterMs);
  first.unref();
  return {
    stop: () => {
      clearTimeout(first);
      clearInterval(interval);
    },
  };
}
