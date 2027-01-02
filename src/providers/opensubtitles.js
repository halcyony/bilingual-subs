import { config } from '../config.js';
import { getJson, getBuffer, sleep } from '../http.js';
import { runningTotal } from '../episode.js';

const NAME = 'opensubtitles';
let session = null; // { token, base }

function headers(extra = {}) {
  const h = { 'Api-Key': config.opensubtitles.apiKey, Accept: 'application/json', ...extra };
  if (session?.token) h.Authorization = `Bearer ${session.token}`;
  return h;
}

// Logging in is optional; it raises the daily download quota.
// A failed login is tried again after a while, and searches at the same time
// share one login (a second one in the same second is throttled).
const LOGIN_RETRY_MS = 15 * 60 * 1000;
let loginRetryAt = 0;
let loggingIn = null;
async function ensureLogin(log) {
  if (!config.opensubtitles.username || !config.opensubtitles.password) return;
  if (session && (session.token || Date.now() < loginRetryAt)) return;
  loggingIn ??= (async () => {
    loginRetryAt = Date.now() + LOGIN_RETRY_MS;
    try {
      const res = await getJson(`${config.opensubtitles.baseUrl}/login`, {
        method: 'POST',
        headers: headers({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ username: config.opensubtitles.username, password: config.opensubtitles.password }),
      });
      session = { token: res.token, base: res.base_url ? `https://${res.base_url}/api/v1` : config.opensubtitles.baseUrl };
    } catch (e) {
      log(`[${NAME}] login failed, continuing anonymously: ${e.message}`);
      session = { token: null, base: config.opensubtitles.baseUrl };
    }
  })().finally(() => {
    loggingIn = null;
  });
  return loggingIn;
}

// Some shows (often anime) are filed with later seasons numbered by running
// total: season 2 episode 2 of a show with a 24-episode season 1 is "S2E26".
// For season 2+, the running-total number is searched too, unless the season
// itself has an episode of that number (it would be another episode).
async function runningTotalEpisode(meta, season, episode) {
  if (season == null || season < 2 || !meta) return null;
  const counts = (await meta).seasonEpisodeCounts;
  const total = runningTotal(counts, season, episode);
  return total > (counts?.[season] ?? 0) ? total : null;
}

// `videoHash`: the player's OpenSubtitles hash of the video file, if it sent one.
// Adding `moviehash` to a search changes what it returns (measured 2026-12-18:
// Shawshank English, 148 results without it, 50 with a hash matching nothing),
// so the normal searches go without it and one extra search with it only
// marks or adds the files made for that exact video (`moviehash_match`,
// carried as `moviehashMatch`). The hash never takes anything away.
export async function search({ imdbId, season, episode, meta, absolute = null, videoHash = null }, log) {
  if (!config.opensubtitles.apiKey) {
    log(`[${NAME}] skipped: OPENSUBTITLES_API_KEY not set`);
    return [];
  }
  await ensureLogin(log);
  const numericId = String(Number.parseInt(imdbId.replace(/^tt/, ''), 10));
  // OpenSubtitles asks for alphabetically sorted params and lowercase values.
  // Two queries so English results can't crowd Chinese ones out of page 1.
  const episodeQuery = season != null && episode != null;
  const episodeNumbers = [episode];
  if (episodeQuery) {
    const total = await runningTotalEpisode(meta, season, episode);
    if (total && total !== episode) episodeNumbers.push(total);
  }
  // Episodes are looked up by the show's id (parent_imdb_id) + numbers.
  const paramsFor = (ep, languages, extra = {}) =>
    episodeQuery
      ? { episode_number: String(ep), languages, ...extra, order_by: 'download_count', parent_imdb_id: numericId, season_number: String(season), type: 'episode' }
      : { imdb_id: numericId, languages, ...extra, order_by: 'download_count', type: 'movie' };
  const get = (params) => getJson(`${config.opensubtitles.baseUrl}/subtitles?${new URLSearchParams(params)}`, { headers: headers() });
  const queries = (episodeQuery ? episodeNumbers : [null]).flatMap((ep) =>
    // zh-ca is Cantonese: written Chinese too, used when nothing else is there.
    ['en', 'ze,zh-ca,zh-cn,zh-tw'].map((languages) => get(paramsFor(ep, languages))),
  );
  // An absolute-number retry (pipeline.js) also asks with no season, for
  // shows filed under one season number other than 1.
  if (episodeQuery && absolute != null) queries.push(...absoluteQueries(numericId, absolute, log));
  const hashQuery = videoHash
    ? get(paramsFor(episode, 'en,ze,zh-ca,zh-cn,zh-tw', { moviehash: String(videoHash).toLowerCase() })).catch((e) => {
        log(`[${NAME}] video hash search failed: ${e.message}`);
        return { data: [] };
      })
    : null;
  const results = await Promise.all(queries);
  const out = [];
  const byId = new Map();
  const toResult = (a, file) => ({
    provider: NAME,
    byId: true, // found by IMDb id, so it is for this title
    id: `${NAME}:${a.subtitle_id}`,
    releases: [a.release, file.file_name].filter(Boolean),
    labelLang: String(a.language || '').toLowerCase(),
    uploader: a.uploader?.name && !/^anonymous$/i.test(a.uploader.name) ? a.uploader.name : null, // src/season.js
    downloads: a.download_count || 0,
    moviehashMatch: false,
    flags: {
      aiTranslated: Boolean(a.ai_translated),
      machineTranslated: Boolean(a.machine_translated),
      foreignPartsOnly: Boolean(a.foreign_parts_only),
      // Films split over several CDs: only the first part is downloaded.
      multiPart: (a.files?.length || 0) > 1,
    },
    text: [a.release, a.comments].filter(Boolean).join(' '),
    // What OpenSubtitles files it under, for checking the episode title.
    ...(episodeQuery ? episodeInfo(a) : {}),
    download: () => download(file.file_id, file.file_name, log),
  });
  for (const res of results) {
    for (const item of res.data || []) {
      const a = item.attributes;
      const file = a.files?.[0];
      if (!file || byId.has(a.subtitle_id)) continue;
      const r = toResult(a, file);
      byId.set(a.subtitle_id, r);
      out.push(r);
    }
  }
  // Only the hash-matched files of the hash search count; the rest is ignored.
  for (const item of (await hashQuery)?.data || []) {
    const a = item.attributes;
    const file = a.files?.[0];
    if (!file || !a.moviehash_match) continue;
    let r = byId.get(a.subtitle_id);
    if (!r) {
      r = toResult(a, file);
      byId.set(a.subtitle_id, r);
      out.push(r);
    }
    r.moviehashMatch = true;
  }
  return out;
}

// The season-less form is an extra: if the API refuses it, the season 1
// results still count.
function absoluteQueries(numericId, absolute, log) {
  return ['en', 'ze,zh-ca,zh-cn,zh-tw'].map(async (languages) => {
    const qs = new URLSearchParams({ episode_number: String(absolute), languages, order_by: 'download_count', parent_imdb_id: numericId, type: 'episode' });
    try {
      return await getJson(`${config.opensubtitles.baseUrl}/subtitles?${qs}`, { headers: headers() });
    } catch (e) {
      log(`[${NAME}] episode ${absolute} with no season: ${e.message}`);
      return { data: [] };
    }
  });
}

function episodeInfo(a) {
  const f = a.feature_details || {};
  return {
    episodeTitle: f.title ?? null,
    showTitle: f.parent_title ?? null,
    episodeNumber: f.episode_number ?? null,
    seasonNumber: f.season_number ?? null,
  };
}

// The episode titles OpenSubtitles knows for one season, from a search
// without an episode number: [{ episode, title, showTitle }], one entry per
// episode number seen (the first title met for it). Results come in
// download-count order, so an episode with few subtitles may only be on a
// later page: every page is read, up to SEASON_PAGES.
export const SEASON_PAGES = 5;
export async function seasonEpisodeTitles({ imdbId, season }, log) {
  if (!config.opensubtitles.apiKey) return [];
  await ensureLogin(log);
  const numericId = String(Number.parseInt(imdbId.replace(/^tt/, ''), 10));
  const items = [];
  for (let page = 1, pages = 1; page <= Math.min(pages, SEASON_PAGES); page++) {
    // Alphabetical params; page 1 is asked for without one, as before.
    const params = { order_by: 'download_count', ...(page > 1 ? { page: String(page) } : {}), parent_imdb_id: numericId, season_number: String(season), type: 'episode' };
    const res = await getJson(`${config.opensubtitles.baseUrl}/subtitles?${new URLSearchParams(params)}`, { headers: headers() });
    items.push(...(res.data || []));
    pages = Number(res.total_pages) || 1;
  }
  const byEpisode = new Map();
  for (const item of items) {
    const info = episodeInfo(item.attributes || {});
    if (info.episodeNumber == null || (info.seasonNumber != null && info.seasonNumber !== season)) continue;
    const known = byEpisode.get(info.episodeNumber);
    if (!known || (!known.title && info.episodeTitle)) {
      byEpisode.set(info.episodeNumber, { episode: info.episodeNumber, title: info.episodeTitle, showTitle: info.showTitle });
    }
  }
  return [...byEpisode.values()].sort((x, y) => x.episode - y.episode);
}

// OpenSubtitles rejects bursts of API requests (HTTP 429), so the requests for
// download links run one at a time with a short gap, and a 429 is retried
// after a pause. The files themselves come from a file server and are fetched
// in parallel, outside the queue.
let queue = Promise.resolve();
const GAP_MS = 400;

// A request that never answers holds up everything behind it, for every title.
// It normally takes well under a second. After two in a row the rest is left
// out for a while, then one tries again.
const LINK_TIMEOUT_MS = 5000;
const MAX_HUNG = 2;
const HUNG_PAUSE_MS = 60000;
let hung = 0;
let hungUntil = 0;
async function linkInTime(fileId, log) {
  if (hung >= MAX_HUNG && Date.now() < hungUntil) throw new Error('left out: the last download links never came');
  try {
    const link = await requestLink(fileId, log);
    hung = 0;
    return link;
  } catch (e) {
    if (e.timedOut) {
      hung++;
      hungUntil = Date.now() + HUNG_PAUSE_MS;
    } else hung = 0;
    throw e;
  }
}

async function download(fileId, fileName, log = () => {}) {
  const link = queue.then(() => linkInTime(fileId, log));
  queue = link.catch(() => {}).then(() => sleep(GAP_MS));
  return [{ name: `${fileName || fileId}.srt`, data: await getBuffer(await link) }];
}

async function requestLink(fileId, log, attempt = 1, renewed = false) {
  const base = session?.base || config.opensubtitles.baseUrl;
  let res;
  try {
    res = await getJson(`${base}/download`, {
      method: 'POST',
      headers: headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ file_id: fileId, sub_format: 'srt' }),
      timeoutMs: Math.min(LINK_TIMEOUT_MS, config.httpTimeoutMs),
    });
  } catch (e) {
    if (e.status === 429 && attempt < 3) {
      await sleep(1500 * attempt);
      return requestLink(fileId, log, attempt + 1, renewed);
    }
    // The login token expires, but the server runs for weeks on one login:
    // log in again once and retry (anonymously if the login fails).
    if (e.status === 401 && session?.token && !renewed) {
      log(`[${NAME}] login expired, logging in again`);
      session = null;
      await ensureLogin(log);
      return requestLink(fileId, log, attempt, true);
    }
    throw e;
  }
  if (!res.link) throw new Error(`no download link (${res.message || 'quota?'})`);
  return res.link;
}
