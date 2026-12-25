// Finds the copy being played (or, failing that, one of exactly the same length
// and speed) among the owner's AIOStreams entries and reads the times of the
// subtitles inside it. See lead/briefs/v0.20-plan.md.
// Stream addresses are private: they are never logged, saved or put in an error.
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { listStreams } from './aiostreams.js';
import { config } from './config.js';
import { isEpisode, isYouTube, nameMatchesEpisode, videoKey, videoLabel } from './episode.js';
import { readMp4 } from './mp4.js';
import { isScrambled } from './names.js';
import { features } from './release.js';

const REQUEST_MS = 10_000;
const AT_A_TIME = 2;
const FAILURES_IN_A_ROW = 3;
// Read in one request at the start; readMkv's first 700 kB are served from it.
const FIRST_BYTES = 700 * 1024;
const MAX_SIBLINGS = 3;
const SAME_LENGTH_MS = 300;
// When the own copy is an MP4: the MKV's length can differ by a frame or an audio tail.
const MP4_LENGTH_MS = 1000;
// Smaller size over larger: a post's size includes its overhead.
const RENAMED_SIZE = 0.8;
const VIDEO_EXT = /\.(mkv|mp4|avi|m4v|ts|m2ts|wmv)$/i;
const MAX_REMEMBERED = 200;
const NOTHING_MS = 24 * 60 * 60 * 1000;
const NOT_A_FILE = new Set(['p2p', 'external', 'youtube', 'live', 'info', 'error', 'statistic']);

// ---- reading a copy -------------------------------------------------------

// At most AT_A_TIME requests at once, over every reader there is.
let active = 0;
const queue = [];
function slot(signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('out of time'));
    const stop = () => {
      queue.splice(queue.indexOf(go), 1);
      reject(new Error('out of time'));
    };
    const go = () => {
      signal?.removeEventListener('abort', stop);
      active++;
      resolve();
    };
    if (active < AT_A_TIME) return go();
    queue.push(go);
    signal?.addEventListener('abort', stop, { once: true });
  });
}
const release = () => {
  active--;
  queue.shift()?.();
};

// An error that carries no address. `status` is the HTTP status, when there was one.
// `ours` marks a message that is safe to log.
const failure = (message, status) => Object.assign(new Error(message), { ours: true }, status ? { status } : {});

// The first `want` bytes of a body; the rest is thrown away.
async function take(res, want) {
  const parts = [];
  let got = 0;
  const reader = res.body.getReader();
  try {
    while (got < want) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      got += value.length;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  return Buffer.concat(parts).subarray(0, want);
}

// One Range request -> { data, total, url (after redirects) }.
async function range(url, headers, offset, length, signal) {
  const timeout = AbortSignal.timeout(REQUEST_MS);
  let res;
  try {
    res = await fetch(url, {
      headers: { 'User-Agent': config.userAgent, ...headers, Range: `bytes=${offset}-${offset + length - 1}` },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (res.status !== 206) throw failure(res.status === 200 ? 'no Range support' : `HTTP ${res.status}`, res.status);
    const m = /^bytes (\d+)-\d+\/(\d+)$/.exec(res.headers.get('content-range') || '');
    if (!m || Number(m[1]) !== offset) throw failure('unusable Content-Range', 206);
    const total = Number(m[2]);
    const want = Math.max(0, Math.min(length, total - offset));
    const data = await take(res, want);
    if (data.length !== want) throw failure('cut short', 206);
    return { data, total, url: res.url || url };
  } catch (e) {
    res?.body?.cancel().catch(() => {});
    if (e.ours) throw e;
    throw failure(signal?.aborted ? 'out of time' : timeout.aborted ? 'timed out' : 'no connection');
  }
}

// Stops for good at a 429 or FAILURES_IN_A_ROW failed requests.
const newBreaker = () => ({ failures: 0, stopped: false, last: null });

async function guarded(copy, offset, length, breaker, signal) {
  await slot(signal);
  try {
    if (breaker.stopped) throw failure('stopped after refused requests', breaker.last);
    let got;
    try {
      got = await range(copy.direct || copy.url, copy.headers, offset, length, signal);
    } catch (e) {
      if (!signal?.aborted) {
        breaker.failures++;
        breaker.last = e.status || null;
        if (e.status === 429 || breaker.failures >= FAILURES_IN_A_ROW) breaker.stopped = true;
      }
      throw e;
    }
    breaker.failures = 0;
    copy.direct = got.url; // the redirect is not asked for again
    copy.size = got.total;
    return got;
  } finally {
    release();
  }
}

function reader(copy, breaker, { signal, first = null, onFail } = {}) {
  return async (offset, length) => {
    const end = Math.min(offset + length, copy.size ?? offset + length);
    if (!(end > offset) || offset < 0) return Buffer.alloc(0);
    const have = first && offset < first.length ? first.subarray(offset, Math.min(end, first.length)) : null;
    const from = offset + (have?.length || 0);
    if (from >= end) return have;
    try {
      const { data } = await guarded(copy, from, end - from, breaker, signal);
      return have ? Buffer.concat([have, data]) : data;
    } catch (e) {
      onFail?.(e);
      throw e;
    }
  };
}

// A gentle read(offset, length) for a copy: what findRuler returns, or its
// `copy`. Rejects with `status` 429 or 5xx when the server refused; after a
// 429 or three failures in a row every further read rejects without asking.
export function readerFor(copy) {
  const c = copy?.copy ?? copy;
  if (!c?.url) return async () => { throw failure('no address for this copy'); };
  return reader({ url: c.url, headers: c.headers, size: c.size }, newBreaker());
}

// ---- the entries ----------------------------------------------------------

function entryOf(s) {
  const d = s?.streamData || {};
  const type = typeof d.type === 'string' ? d.type : null;
  if (typeof s?.url !== 'string' || !/^https?:\/\//i.test(s.url) || NOT_A_FILE.has(type)) return null;
  const names = [s.behaviorHints?.filename, d.filename].filter((n) => typeof n === 'string' && n);
  const size = Number(s.behaviorHints?.videoSize ?? d.size);
  const headers = s.behaviorHints?.proxyHeaders?.request;
  return {
    url: s.url,
    headers: headers && typeof headers === 'object' ? headers : {},
    names,
    name: names[0] || null,
    release: typeof d.folderName === 'string' && d.folderName ? d.folderName : names[0] || '',
    size: Number.isSafeInteger(size) && size > 0 ? size : null,
    type,
    cached: d.service?.cached !== false,
  };
}

const typeRank = (e) => (e.type === 'debrid' ? 0 : e.type === 'usenet' ? 2 : 1);
const byCost = (a, b) => Number(!a.cached) - Number(!b.cached) || typeRank(a) - typeRank(b);

// A usenet copy is renamed after its first play: the same name but for the video
// extension, and about the same size.
function renamedEntry(entries, filename, videoSize) {
  if (!filename || !videoSize || isScrambled(filename)) return null;
  const stem = (n) => n.replace(VIDEO_EXT, '').toLowerCase();
  const alike = (e, n) => !isScrambled(n) && stem(n) === stem(filename)
    && (e.type === 'usenet' || !VIDEO_EXT.test(filename) || !VIDEO_EXT.test(n));
  const close = entries.filter((e) => e.size && Math.min(e.size, videoSize) / Math.max(e.size, videoSize) >= RENAMED_SIZE
    && e.names.some((n) => alike(e, n)));
  const off = (e) => Math.abs(e.size - videoSize);
  const best = Math.min(...close.map(off));
  const nearest = close.filter((e) => off(e) === best);
  // Two sizes equally near: unknown.
  return new Set(nearest.map((e) => e.size)).size === 1 ? nearest.sort(byCost)[0] : null;
}

export function ownEntry(entries, filename, videoSize) {
  const named = filename ? entries.filter((e) => e.names.includes(filename)) : [];
  if (named.length) {
    const sized = videoSize ? named.filter((e) => e.size === videoSize) : [];
    if (sized.length) return sized.sort(byCost)[0];
    // Several entries of different sizes and nothing to tell them apart: unknown.
    return new Set(named.map((e) => e.size)).size === 1 ? named.sort(byCost)[0] : null;
  }
  if (!videoSize || (filename && !isScrambled(filename))) return renamedEntry(entries, filename, videoSize);
  const sized = entries.filter((e) => e.size === videoSize);
  return new Set(sized.map((e) => e.url)).size === 1 ? sized[0] : null;
}

// Other files that might be the same length, the cheapest and likeliest first.
function siblingsOf(entries, own, video) {
  const mine = features(own.release);
  const alike = (e) => {
    const f = features(e.release);
    return Number(Boolean(mine.source) && f.source === mine.source) + Number(Boolean(mine.group) && f.group === mine.group);
  };
  const sameFile = (a, b) => a.url === b.url || (a.name === b.name && a.size === b.size);
  const out = [];
  // An MP4 or AVI has no times to give.
  const others = entries.filter((e) => e.cached && !sameFile(e, own) && !/\.(mp4|m4v|avi|wmv)$/i.test(e.name || '')
    && !(isEpisode(video) && e.name && nameMatchesEpisode(e.name, video.season, video.episode) === false));
  for (const e of others.sort((a, b) => typeRank(a) - typeRank(b) || alike(b) - alike(a))) {
    if (!out.some((o) => sameFile(o, e))) out.push(e);
  }
  return out.slice(0, MAX_SIBLINGS);
}

// ---- the track ------------------------------------------------------------

// Signs animated frame by frame put thousands of entries among the dialogue
// (The Apothecary Diaries S02E02, a BluRay copy: 27,268 in 24 minutes, where the
// spoken lines are 322). Such a track says nothing about when people speak.
// Full films have about 20 a minute, shows and clears of pictures included.
const LINES_A_MINUTE = 60;

export function chooseTrack(tracks, video, durationMs) {
  const least = isEpisode(video) && durationMs > 0 && durationMs < 30 * 60 * 1000 ? 50 : 100;
  const most = Math.max(durationMs > 0 ? durationMs / 60_000 : 120, 10) * LINES_A_MINUTE;
  const full = (tracks || []).filter((t) => !t.forced && !/comment/i.test(t.name || '') && t.events.length >= least && t.events.length <= most);
  const rank = (t) => (t.lang === 'en' ? 0 : t.lang === 'zh' ? 2 : 4) + (t.lang === 'en' || t.lang === 'zh' ? Number(t.kind !== 'text') : 0);
  return full.sort((a, b) => rank(a) - rank(b) || Number(a.sdh) - Number(b.sdh) || b.events.length - a.events.length)[0] || null;
}

// Event lists are kept only for the chosen track and up to two full English
// and Chinese tracks of each kind (some files carry forty languages).
function slim(tracks, chosen) {
  const count = {};
  return tracks.map((t) => {
    if (t === chosen) return t;
    const key = `${t.lang}/${t.kind}`;
    if ((t.lang === 'en' || t.lang === 'zh') && !t.forced && (count[key] = (count[key] || 0) + 1) <= 2) return t;
    return { ...t, events: [] };
  });
}

// ---- what is remembered ---------------------------------------------------

// One file per title, so a save or a look-up only touches that title's.
const folder = () => path.join(config.logsDir, 'rulers');
const fileFor = (key) => path.join(folder(), `${createHash('sha256').update(key).digest('hex').slice(0, 32)}.json`);
const OUR_FILE = /^[0-9a-f]{32}\.json$/;
let saving = Promise.resolve();
// Addresses, in memory only: key -> copy.
const copies = new Map();
function keepCopy(key, copy) {
  copies.delete(key);
  copies.set(key, copy);
  while (copies.size > MAX_REMEMBERED) copies.delete(copies.keys().next().value);
}

// What was saved for this key, or null (none, unreadable or damaged).
async function recall(key) {
  const saved = await readFile(fileFor(key), 'utf8').then(JSON.parse).catch(() => null);
  return saved?.key === key ? saved : null;
}

// Removes the oldest of our files beyond MAX_REMEMBERED, never the one just written.
async function prune(written) {
  const others = (await readdir(folder())).filter((f) => OUR_FILE.test(f) && f !== written);
  const extra = others.length + 1 - MAX_REMEMBERED;
  if (extra <= 0) return;
  const aged = await Promise.all(others.map(async (f) => ({ f, at: (await stat(path.join(folder(), f)).catch(() => null))?.mtimeMs ?? 0 })));
  for (const { f } of aged.sort((a, b) => a.at - b.at).slice(0, extra)) await unlink(path.join(folder(), f)).catch(() => {});
}

async function remember(key, entry) {
  const file = fileFor(key);
  saving = saving.then(async () => {
    await mkdir(folder(), { recursive: true });
    await writeFile(`${file}.tmp`, JSON.stringify({ key, at: Date.now(), ...entry }));
    await rename(`${file}.tmp`, file);
    await prune(path.basename(file));
  }).catch(() => {});
  await saving;
}

const pack = (r, size) => ({
  file: r.file,
  size,
  source: r.source,
  fps: r.fps,
  durationMs: r.durationMs,
  chosen: r.tracks.indexOf(r.track),
  tracks: r.tracks.map((t) => ({
    ...t,
    strip: t.strip ? Buffer.from(t.strip).toString('base64') : null,
    events: t.events.map((e) => [e.startMs, e.endMs, e.clusterPos, e.relPos]),
  })),
});

function unpack(saved) {
  const tracks = saved.tracks.map((t) => ({
    ...t,
    strip: t.strip ? Buffer.from(t.strip, 'base64') : null,
    events: t.events.map(([startMs, endMs, clusterPos, relPos]) => ({ startMs, endMs, clusterPos, relPos })),
  }));
  const { source, fps, durationMs, file } = saved;
  return { track: tracks[saved.chosen], tracks, source, fps, durationMs, file };
}

// `copy` (the address) is not enumerable, so it cannot be saved or logged by accident.
const withCopy = (result, copy) => (copy ? Object.defineProperty(result, 'copy', { value: copy, configurable: true }) : result);

// ---- the search -----------------------------------------------------------

const describe = (r) => `${r.source} copy ${r.file || '(no name)'}: ${r.track.lang || 'unknown'} ${r.track.kind} track, ${r.track.events.length} events`;

// Reads one entry: { info (readMkv's or readMp4's answer, or null), copy, failed (reason or null) }.
// With `mp4`, a copy that is not Matroska is tried as MP4 (length and speed only).
async function readEntry(entry, readMkv, breaker, signal, { mp4 = false } = {}) {
  const copy = { url: entry.url, headers: entry.headers, size: null };
  let failed = null;
  try {
    const head = await guarded(copy, 0, FIRST_BYTES, breaker, signal);
    copy.size = head.total;
    const read = reader(copy, breaker, { signal, first: head.data, onFail: (e) => (failed = e.message) });
    let info = await readMkv(read, head.total);
    if (!info && mp4) {
      const found = await readMp4(read, head.total);
      info = found && { ...found, mp4: true };
    }
    return { info, copy, failed };
  } catch (e) {
    // Any other message (from the reading of the file) could hold anything.
    const why = e?.ours ? e.message : 'reading it failed';
    // A server without Range support is an answer about the file, not a passing fault.
    return { info: null, copy, failed: why === 'no Range support' ? null : failed || why, why };
  }
}

async function search(video, { filename, videoSize, log, key, readMkv, signal, deadline, out }) {
  const saved = await recall(key);
  if (saved?.none && Date.now() - saved.at < NOTHING_MS) return;
  if (saved && !saved.none) {
    try {
      const result = unpack(saved);
      // Chosen again: the rules may have changed since it was saved.
      if (result.track) result.track = chooseTrack(result.tracks, video, result.durationMs);
      if (result.track) out.result = result;
    } catch {} // a damaged entry is read again
  }
  if (out.result) {
    if (copies.has(key)) {
      withCopy(out.result, copies.get(key));
      return;
    }
  }

  const listed = await listStreams(video, Math.max(1, Math.min(15_000, deadline - Date.now())));
  if (signal.aborted) return;
  if (listed.error) {
    log(`ruler: AIOStreams gave no list (${listed.error})`);
    return;
  }
  const entries = listed.streams.map(entryOf).filter(Boolean);

  if (out.result) {
    // Remembered times; only the address is new (for reading the words).
    // A usenet copy is listed under its new name and size by now (ownEntry).
    const e = entries.find((x) => x.name === saved.file && x.size === saved.size) || ownEntry(entries, saved.file, saved.size);
    if (e) {
      // The listed size can differ a little from the file's own, so none is set.
      const copy = { url: e.url, headers: e.headers, size: null };
      keepCopy(key, copy);
      withCopy(out.result, copy);
    }
    return;
  }

  const own = ownEntry(entries, filename, videoSize);
  if (!own) {
    log(`ruler: the copy being played is not in the list (${entries.length} entries)`);
    return;
  }
  const mkv = readMkv || (await import('./mkv.js')).readMkv;
  const breaker = newBreaker();

  const done = async (entry, got, source) => {
    const track = chooseTrack(got.info.tracks, video, got.info.durationMs);
    if (!track) return false;
    const result = { track, tracks: slim(got.info.tracks, track), source, fps: got.info.fps, durationMs: got.info.durationMs, file: entry.name };
    out.result = withCopy(result, got.copy);
    log(`ruler: ${describe(result)}`);
    if (!got.failed) {
      keepCopy(key, got.copy);
      await remember(key, pack(result, entry.size));
    }
    return true;
  };
  const nothing = async (why, unsure) => {
    log(`ruler: nothing found, ${why}`);
    if (!unsure && !signal.aborted) await remember(key, { none: true });
  };

  const mine = await readEntry(own, mkv, breaker, signal, { mp4: true });
  if (signal.aborted) return;
  const isMp4 = Boolean(mine.info?.mp4);
  if (isMp4) log('ruler: the copy being played is MP4, no times inside');
  if (mine.info && (await done(own, mine, 'own'))) return;
  if (!mine.info) return nothing(`the own copy could not be read (${mine.why || mine.failed || 'not Matroska or MP4'})`, mine.failed);
  const { fps } = mine.info;
  // An MP4 is compared by its video track's own length.
  const durationMs = isMp4 ? mine.info.videoMs : mine.info.durationMs;
  const within = isMp4 ? MP4_LENGTH_MS : SAME_LENGTH_MS;
  if (!(durationMs > 0) || !fps) return nothing('no usable times, and the length or speed is unknown', mine.failed);

  let unsure = Boolean(mine.failed);
  for (const entry of siblingsOf(entries, own, video)) {
    if (breaker.stopped || signal.aborted) break;
    const got = await readEntry(entry, mkv, breaker, signal);
    if (signal.aborted) return;
    unsure ||= Boolean(got.failed);
    if (!got.info || got.info.fps !== fps || !(Math.abs(got.info.durationMs - durationMs) <= within)) continue;
    if (await done(entry, got, 'sibling')) return;
  }
  await nothing('no usable times in the own copy or another of its length', unsure || breaker.stopped);
}

// The times of the subtitles inside the copy being played:
// { track, tracks, source: 'own' | 'sibling', fps, durationMs, file } or null.
// Never throws. `readMkv` is for tests.
export async function findRuler(video, { filename = null, videoSize = null, log = () => {}, budgetMs = 8000, readMkv } = {}) {
  const out = { result: null };
  const abort = new AbortController();
  let timer;
  try {
    if (isYouTube(video) || !config.aiostreamsUrl || (!filename && !videoSize)) return null;
    const key = `${videoKey(video)}|${filename || ''}|${videoSize || ''}`;
    const outOfTime = new Promise((resolve) => {
      timer = setTimeout(() => {
        abort.abort();
        resolve('late');
      }, budgetMs);
    });
    const work = search(video, { filename, videoSize, log, key, readMkv, signal: abort.signal, deadline: Date.now() + budgetMs, out });
    if ((await Promise.race([work, outOfTime])) === 'late') log(`ruler: ${videoLabel(video)} out of time after ${budgetMs} ms`);
  } catch (e) {
    // Only the kind of error: a message could hold an address.
    log(`ruler: failed (${e?.name || 'error'})`);
  } finally {
    clearTimeout(timer);
  }
  return out.result;
}
