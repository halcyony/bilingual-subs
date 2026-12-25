import { AsyncLocalStorage } from 'node:async_hooks';
import { config, VERSION } from './config.js';
import { ensure, status, jobKey, refreshIfStale, prefetchNext, savedMode, stillImproving } from './jobs.js';
import { noteName, realNameOf, tellsVersion } from './names.js';
import { parseVideoId, isEpisode, isYouTube, videoKey, videoLabel } from './episode.js';
import { hasTrack } from './youtube.js';
import { isAnimeId, resolveAnimeId } from './anime.js';
import { countAnswer, isNuvioPhone, isNuvioTv } from './stats.js';
import { LIMIT_REACHED } from './translate.js';

// The subtitle URL handed to Stremio must be absolute and reachable from the
// player, so it's built from the Host header of the incoming request
// (localhost, LAN IP or tunnel — whatever the client used).
export const requestContext = new AsyncLocalStorage();

const pkgVersion = VERSION;

export const manifest = {
  id: 'community.bilingual-subs.zh-en',
  version: pkgVersion,
  name: 'Bilingual Subs 中英双语',
  description: 'Chinese + English two-line subtitles. Finds an existing bilingual file, or merges the best Chinese and English subtitles, aligned with alass.',
  resources: ['subtitles'],
  // 'anime' for anime catalogs that use their own type name.
  types: ['movie', 'series', 'anime'],
  // Kitsu / MyAnimeList ids come from anime catalogs; see src/anime.js.
  // 'huayu-': the Cinema add-on's YouTube dramas (src/youtube.js).
  idPrefixes: ['tt', 'kitsu:', 'mal:', 'huayu-'],
  catalogs: [],
};

const b64url = (s) => Buffer.from(s, 'utf8').toString('base64url');

// In the link, an episode id "tt0412142:1:6" is written "tt0412142_1_6".
// The link ends in a readable file name because players label the track with
// it: Nuvio's automatic subtitle picker re-runs after every seek and switches
// to a built-in track unless it recognises the active one as your preferred
// language ("Chinese" in the label; mpv also tags ".zh.srt" as Chinese).
export const SUB_FILE_NAME = 'Chinese-English.zh.srt';
export const ALT_FILE_NAME = 'Chinese-English.alt.zh.srt';
export const NEXT_FILE_NAME = 'Chinese-English.next.zh.srt';
export const LARGE_FILE_NAME = 'Chinese-English.large.zh.ass';
export const LARGE_ALT_FILE_NAME = 'Chinese-English.large.alt.zh.ass';
export const TRADITIONAL_FILE_NAME = 'Chinese-English.traditional.zh.ass';
export const PINYIN_FILE_NAME = 'Chinese-English.pinyin.zh.ass';
export const JYUTPING_FILE_NAME = 'Chinese-English.jyutping.zh.ass';

// In Nuvio's TV app's list the SRT links carry ".wait": they are answered when
// the subtitle is done (holdFor in bin/server.js). The app sends another user
// agent when it downloads a subtitle, so the link itself has to say it.
function subtitleUrl(video, filename, name = SUB_FILE_NAME) {
  const base = requestContext.getStore()?.baseUrl || `http://127.0.0.1:${config.port}`;
  if (isNuvioTv(userAgent()) && name.endsWith('.srt')) name = name.replace('.', '.wait.');
  return `${base}/sub/${videoKey(video).replace(/:/g, '_')}/${filename ? b64url(filename) : '_'}/${name}`;
}

// The video file's OpenSubtitles hash (16 hex digits) and size in bytes, which
// Stremio and Nuvio send in the extras when they know them (not always on the
// first request). Anything malformed is ignored.
export function videoFile(extra) {
  const hash = String(extra?.videoHash || '').trim().toLowerCase();
  const size = Number(extra?.videoSize);
  return {
    videoHash: /^[0-9a-f]{16}$/.test(hash) ? hash : null,
    videoSize: Number.isSafeInteger(size) && size > 0 ? size : null,
  };
}

const timeout = (ms) => new Promise((r) => setTimeout(() => r(null), ms));

// Nuvio's Android/iOS app (user agent "Nuvio/...", "NuvioMobile/..." or its
// HTTP library "okhttp/...") waits 10 s for the list, so it can be given longer. Others
// (Nuvio's desktop app, Stremio) keep the short wait.
const userAgent = () => requestContext.getStore()?.userAgent || '';
export const answerWaitFor = (ua) => (isNuvioPhone(ua) ? config.answerWaitMobileMs : config.answerWaitMs);
const answerWaitMs = () => answerWaitFor(userAgent());

// The add-on as { manifest, get(resource, type, id, extra) }; src/router.js
// serves it over HTTP. Only the "subtitles" resource exists.
export function buildAddon(log = console.log) {
  const subtitles = async ({ type, id, extra }) => {
    let video;
    try {
      video = isAnimeId(id) ? await resolveAnimeId(id, log) : parseVideoId(id);
    } catch (e) {
      log(`subtitles request ${id}: ${e.message}`);
      return { subtitles: [] };
    }
    if (!video) {
      if (isAnimeId(id)) log(`subtitles request ${id}: no IMDb id known for it, skipped`);
      return { subtitles: [] };
    }
    if (type === 'movie' && isEpisode(video)) return { subtitles: [] };
    if (type === 'series' && !isEpisode(video)) return { subtitles: [] };
    // A YouTube video's file name says nothing: one result per episode.
    const youtube = isYouTube(video);
    const filename = youtube ? null : extra?.filename || null;
    const file = videoFile(extra);
    const via = isAnimeId(id) ? ` (from ${id})` : '';
    log(`subtitles request ${videoLabel(video)}${via}${filename ? ` (${filename})` : ''}${file.videoHash ? ` [hash ${file.videoHash}]` : ''}`);

    // Per app: how often the list was ready, a placeholder, or empty (src/stats.js).
    const count = (outcome) => countAnswer(userAgent(), outcome).catch(() => {});
    // Most YouTube shows have their Chinese in the picture: nothing to search
    // or wait for. Kept an hour, so a later import is soon seen.
    if (youtube && !(await hasTrack(video, log))) {
      await count('empty');
      log(`  no saved track for ${videoLabel(video)}`);
      return { subtitles: [], cacheMaxAge: 3600 };
    }
    await noteName(video, filename, file.videoSize); // src/names.js
    const s = await status(jobKey(video, filename));
    // An empty answer may be cached by the player only until the next retry.
    // Never empty when something only failed for now: Nuvio's TV app hides its
    // whole CC button for an empty list, and asks once per playback (owner,
    // 2026-12-25). The usual entry says to select it again, and then searches.
    const emptyFor = ({ retryInMs, error, forNow }) => (forNow && !String(error ?? '').includes(LIMIT_REACHED) ? {
      subtitles: [{ id: `bilingual-${videoKey(video)}`, url: subtitleUrl(video, filename), lang: config.subtitleLang, label: config.subtitleLabel }],
      noStore: true,
    } : {
      // Over the monthly translation cap: one entry whose label says so.
      subtitles: String(error ?? '').includes(LIMIT_REACHED)
        ? [{ id: `bilingual-${videoKey(video)}`, url: subtitleUrl(video, filename), lang: config.subtitleLang, label: `${config.subtitleLabel}: ${LIMIT_REACHED}` }]
        : [],
      cacheMaxAge: Math.max(60, Math.min(3600, Math.ceil((retryInMs ?? 3600000) / 1000))),
    });
    if (s.state === 'failed') {
      await count('empty');
      return emptyFor(s);
    }
    // An old saved subtitle is rebuilt in the background; this one is served meanwhile.
    if (s.state === 'ready') {
      refreshIfStale(video, filename, log, file);
      prefetchNext(video, filename, log); // the next episode, in the background
    }
    // The job key is id + file name only, so a hash that turns up on a later
    // request joins the search already made; a finished result is not rebuilt for it.
    if (file.videoHash && s.state !== 'none') log(`  video hash ${file.videoHash} arrived after the search started (${s.state}): not searched again`);

    // Give a fresh search a head start (longer for Nuvio phones), then answer with the entry
    // anyway: Nuvio drops late answers. Until the search finishes, the file
    // link serves a "being prepared" placeholder (see bin/server.js).
    let ready = s.state === 'ready';
    let hasAlt = Boolean(s.altFile);
    if (!ready) {
      const job = ensure(video, filename, log, file);
      const done = await Promise.race([job, timeout(answerWaitMs())]);
      if (done && !done.ok) {
        await count('empty');
        return emptyFor(done);
      }
      ready = Boolean(done?.ok);
      hasAlt = Boolean(done?.altFile);
    }
    // A name that does not say which version this is: the labels say so, and the
    // second entry is made for the next likely version (otherVersion, pipeline.js).
    const guess = Boolean(filename) && !tellsVersion(filename) && !(await realNameOf(video, filename, file.videoSize));
    // How the saved result sits on the video's own subtitle times (null: not
    // checked). Not known while the search runs, and never said of YouTube.
    const timing = ready && !youtube ? (await savedMode(video, filename)).timing ?? null : null;
    const checked = ready && !youtube && !timing?.ok && (timing ? 'timing may be off' : 'timing not checked');
    const label = (...notes) => {
      // Measured and found right, it is not a guess whatever the name says.
      const said = [...notes, checked, guess && !timing?.ok && 'timing is a guess'].filter(Boolean).join(', ');
      return said ? `${config.subtitleLabel} (${said})` : config.subtitleLabel;
    };
    const entries = [{ id: `bilingual-${videoKey(video)}`, url: subtitleUrl(video, filename), lang: config.subtitleLang, label: label() }];
    // First, as the owner prefers it (2026-12-23): the same subtitle as ASS with
    // a larger Chinese line. The plain one follows, for players that ignore ASS sizes.
    // On Nuvio's TV app it is second, never first: picking an ASS file there
    // reloads the video once and greys out the app's own subtitle options. It is
    // listed at all because the app takes every size out of an SRT, so this is
    // the one way to a smaller English there (owner, 2026-12-25).
    const tv = isNuvioTv(userAgent());
    const large = config.largeChinese && !tv;
    if (config.largeChinese) entries.splice(tv ? 1 : 0, 0, { id: `bilingual-large-${videoKey(video)}`, url: subtitleUrl(video, filename, LARGE_FILE_NAME), lang: config.subtitleLang, label: label(tv ? 'smaller English' : 'large Chinese') });
    // Next entry: the same subtitle in the other timing group's timing,
    // labelled "... (alt timing)" where the player shows labels. Nuvio only
    // asks once per playback, so while the search is still running the entry
    // is listed anyway; if no second timing turns up, its link serves the main
    // file (see bin/server.js).
    if (!youtube && (hasAlt || !ready)) entries.push({ id: `bilingual-alt-${videoKey(video)}`, url: subtitleUrl(video, filename, guess && large ? LARGE_ALT_FILE_NAME : ALT_FILE_NAME), lang: config.subtitleLang, label: guess ? `${config.subtitleLabel} (out of sync? other version)` : `${config.subtitleLabel} (alt timing)` });
    // Then the second best subtitle, searched only when its link is asked for.
    if (!youtube && config.nextEntry) entries.push({ id: `bilingual-next-${videoKey(video)}`, url: subtitleUrl(video, filename, NEXT_FILE_NAME), lang: config.subtitleLang, label: `${config.subtitleLabel} (wrong subtitle? try next)` });
    // Optional extras, made from the same subtitle when asked for (src/learn.js).
    for (const [on, kind, name, note] of [
      [config.entryTraditional, 'traditional', TRADITIONAL_FILE_NAME, 'Traditional'],
      [config.entryPinyin, 'pinyin', PINYIN_FILE_NAME, 'pinyin'],
      [config.entryJyutping, 'jyutping', JYUTPING_FILE_NAME, 'Jyutping'],
    ]) {
      if (on) entries.push({ id: `bilingual-${kind}-${videoKey(video)}`, url: subtitleUrl(video, filename, name), lang: config.subtitleLang, label: label(note) });
    }
    await count(ready ? 'ready' : 'pending');
    log(`  answered ${videoLabel(video)}${ready ? '' : ' (search still running)'}${hasAlt ? ' + alternative timing' : ''}: lang="${config.subtitleLang}" label="${config.subtitleLabel}" url=${subtitleUrl(video, filename)}`);
    // A finished list may be kept for 6 hours (players such as Nuvio's
    // Android app cache answers on disk). While the search runs the list must
    // not be kept at all, so the next request can show the alternative-timing
    // entry or drop it.
    return ready && !stillImproving(video, filename) ? { subtitles: entries, cacheMaxAge: 6 * 3600 } : { subtitles: entries, noStore: true };
  };
  return {
    manifest,
    get: async (resource, type, id, extra = {}) => {
      if (resource !== 'subtitles') throw Object.assign(new Error(`no handler for ${resource}`), { noHandler: true });
      return subtitles({ type, id, extra });
    },
  };
}
