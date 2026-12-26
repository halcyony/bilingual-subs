import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { isYouTube } from './episode.js';
import { jobKey, onPlay, savedMode, searchAgain } from './jobs.js';
import { readRecords, recordUpgrade } from './report.js';
import { loadShow } from './youtube.js';
import { showImdb } from './youtube-shows.js';

// Better subtitle found (v0.14-M4). A title that only got a machine
// translation, or no Chinese at all, is searched again for a human subtitle
// without waiting to be played: once a day at most, at most PER_DAY titles
// played in the last 30 days, the longest unchecked first, one at a time and
// only while nothing else runs, never translating, and no further that day
// after a quota error. YouTube episodes get at most YOUTUBE_PER_DAY of those
// places, and none when their show has no IMDb number: there is no English to
// find for it. (refreshIfStale in jobs.js only covers saved results
// that are played again.) The dates are kept in logs/watch.json.
const DAY_MS = 24 * 60 * 60 * 1000;
export const PLAYED_WITHIN_MS = 30 * DAY_MS;
export const PER_DAY = 5;
const YOUTUBE_PER_DAY = 1;
// A little under a day, so that the fourth 6-hourly pass is not just too early.
const EVERY_MS = DAY_MS - 60 * 1000;
const NOTIFY_TIMEOUT_MS = 10000;
const QUOTA = /\bHTTP (406|429|509)\b|quota|limit reached|download limit|daily limit|allowed \d+ subtitles/i;

const stateFile = () => path.join(config.logsDir, 'watch.json');

async function readState() {
  try {
    const s = JSON.parse(await readFile(stateFile(), 'utf8'));
    return { lastRun: s.lastRun || 0, items: s.items || {} };
  } catch {
    return { lastRun: 0, items: {} };
  }
}

// Changes are made one after another, through a temp file.
let queue = Promise.resolve();
function change(fn) {
  const done = queue.then(async () => {
    const s = await readState();
    fn(s);
    await mkdir(config.logsDir, { recursive: true });
    await writeFile(`${stateFile()}.tmp`, JSON.stringify(s));
    await rename(`${stateFile()}.tmp`, stateFile());
  });
  queue = done.catch(() => {});
  return done;
}

export function notePlay(video, filename, file = {}, now = Date.now()) {
  const { imdbId, season = null, episode = null } = video;
  return change((s) => {
    const key = jobKey(video, filename);
    const old = s.items[key] || {};
    s.items[key] = {
      ...old,
      video: { imdbId, season, episode },
      filename: filename || null,
      videoHash: file.videoHash || old.videoHash || null,
      videoSize: file.videoSize || old.videoSize || null,
      playedAt: now,
    };
  }).catch(() => {});
}
onPlay(notePlay);

// What a title is waiting for a human subtitle from: 'translated',
// 'would-translate', 'nothing', or null when it is not waiting.
async function waitingFrom(video, filename, record) {
  const { mode } = await savedMode(video, filename);
  if (mode) return ['translated', 'would-translate'].includes(mode) ? mode : null;
  const outcome = String(record?.outcome || '');
  if (outcome === 'translated') return outcome;
  if (outcome === 'nothing' || outcome === 'title-mismatch') return 'nothing';
  return outcome.startsWith('failed: no Chinese subtitle found') ? 'would-translate' : null;
}

// The titles to check, longest unchecked first. Played: noted in watch.json,
// or searched (logs/jobs.jsonl, which also covers plays before this existed).
export async function candidates(now = Date.now()) {
  await queue;
  const { items } = await readState();
  const all = new Map(Object.entries(items).filter(([, i]) => i.video).map(([key, i]) => [key, { ...i }]));
  const records = new Map();
  for (const r of await readRecords()) {
    if (r.another || !r.imdbId) continue;
    const video = { imdbId: r.imdbId, season: r.season ?? null, episode: r.episode ?? null };
    const key = jobKey(video, r.file);
    records.set(key, r);
    const item = all.get(key) || { video, filename: r.file || null, checkedAt: items[key]?.checkedAt };
    item.playedAt = Math.max(item.playedAt || 0, r.at);
    all.set(key, item);
  }
  const out = [];
  const searchable = new Map(); // show id -> whether it has an IMDb number
  for (const [key, item] of all) {
    if (!(now - item.playedAt <= PLAYED_WITHIN_MS)) continue;
    const from = await waitingFrom(item.video, item.filename, records.get(key));
    if (!from) continue;
    if (isYouTube(item.video)) {
      const id = item.video.imdbId;
      if (!searchable.has(id)) searchable.set(id, Boolean(showImdb(id, await loadShow(id, () => {}))));
      if (!searchable.get(id)) continue;
    }
    out.push({ ...item, key, from });
  }
  return out.sort((a, b) => (a.checkedAt || 0) - (b.checkedAt || 0) || b.playedAt - a.playedAt);
}

const titleOf = ({ imdbId, season, episode }, title) => {
  const pad = (n) => String(n).padStart(2, '0');
  return `${title || imdbId}${season != null && episode != null ? ` S${pad(season)}E${pad(episode)}` : ''}`;
};

// One POST per success, the title only. The address is private: a failure is
// one line saying why, without it (the error message may contain it).
// Returns whether it was accepted (the settings page's test says so).
export async function notify(title, log) {
  const url = config.notifyUrl;
  if (!url) return false;
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: title, signal: AbortSignal.timeout(NOTIFY_TIMEOUT_MS) });
    if (!res.ok) log(`notification failed: HTTP ${res.status}`);
    return res.ok;
  } catch (e) {
    log(`notification failed: ${e.cause?.code || e.name}`);
    return false;
  }
}

async function run(log, now) {
  const { lastRun } = await readState();
  // A lastRun ahead of the clock was written while the clock was wrong.
  if (now - lastRun < EVERY_MS && now >= lastRun) return null;
  // Saved first, so a restart does not start the day again.
  await change((s) => {
    s.lastRun = now;
    for (const [key, i] of Object.entries(s.items)) {
      if (now - Math.max(i.playedAt || 0, i.checkedAt || 0) > PLAYED_WITHIN_MS) delete s.items[key];
    }
  });
  const done = { checked: 0, upgraded: 0, quota: false };
  let youtube = 0;
  for (const c of await candidates(now)) {
    if (done.checked >= PER_DAY || done.quota) break;
    if (isYouTube(c.video) && youtube >= YOUTUBE_PER_DAY) continue;
    const r = await searchAgain(c.video, c.filename, log, { videoHash: c.videoHash, videoSize: c.videoSize });
    if (!r) continue;
    done.checked++;
    if (isYouTube(c.video)) youtube++;
    await change((s) => {
      s.items[c.key] = { ...s.items[c.key], checkedAt: now };
    });
    if (r.saved) {
      done.upgraded++;
      const title = titleOf(c.video, r.title);
      await recordUpgrade({ title, from: c.from, to: r.mode }, now);
      log(`better subtitle found for ${title}: ${c.from} -> ${r.mode}`);
      await notify(title, log);
    }
    done.quota = r.trouble.some((t) => QUOTA.test(t));
  }
  if (done.checked) log(`searched ${done.checked} title(s) again for a better subtitle: ${done.upgraded} found${done.quota ? '; stopped for today at a quota error' : ''}`);
  return done;
}

// Called by housekeeping. Returns { checked, upgraded, quota }, or null when
// it is not due (or already under way).
let ticking = false;
export async function watchTick(log = () => {}, now = Date.now()) {
  if (ticking) return null;
  ticking = true;
  try {
    return await run(log, now);
  } finally {
    ticking = false;
  }
}
