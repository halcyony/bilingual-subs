import 'dotenv/config';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The version lives in package.json only.
// The commit the image was built from (Dockerfile build argument).
const COMMIT = (process.env.GIT_COMMIT || '').slice(0, 7);
export const VERSION = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const BUNDLED_ALASS = path.join(ROOT, 'tools', 'alass', process.platform === 'win32' ? 'alass-cli.exe' : 'alass-cli');

// Where cache/, results/ and logs/ live (a mounted volume in Docker).
const DATA_DIR = process.env.DATA_DIR || ROOT;

// "zho", "chi", "zh-cn": a language code. Anything else in SUBTITLE_LANG is a label.
const SUBTITLE_LANG_IS_CODE = /^[a-z]{2,3}(-[a-z0-9]+)?$/i.test(process.env.SUBTITLE_LANG || '');

const int = (v, d) =>(v === undefined || v === '' ? d : Number.parseInt(v, 10));

export const config = {
  commit: COMMIT,
  // Check the add-on after a start (src/selfcheck.js). Only in a built image.
  selfCheck: Boolean(COMMIT) && process.env.SELF_CHECK !== 'off',
  userAgent: process.env.USER_AGENT || `stremio-bilingual-subs v${VERSION}`,
  // A download (a subtitle or an archive of them) larger than this is refused,
  // and so is any single subtitle file taken out of an archive that is larger
  // than the second limit (a small archive can unpack to something huge).
  maxDownloadBytes: int(process.env.MAX_DOWNLOAD_BYTES, 30 * 1024 * 1024),
  maxSubtitleBytes: int(process.env.MAX_SUBTITLE_BYTES, 5 * 1024 * 1024),
  opensubtitles: {
    apiKey: process.env.OPENSUBTITLES_API_KEY || '',
    username: process.env.OPENSUBTITLES_USERNAME || '',
    password: process.env.OPENSUBTITLES_PASSWORD || '',
    baseUrl: 'https://api.opensubtitles.com/api/v1',
  },
  subdl: {
    apiKey: process.env.SUBDL_API_KEY || '',
    baseUrl: 'https://api.subdl.com/api/v1',
    downloadBase: 'https://dl.subdl.com',
  },
  assrt: {
    token: process.env.ASSRT_TOKEN || '',
    baseUrl: 'https://api.assrt.net/v1',
  },
  // Limits seen in its replies: 60 requests a minute, 7,200 a day (a search
  // is 4, each download 1).
  subsource: {
    apiKey: process.env.SUBSOURCE_API_KEY || '',
    baseUrl: process.env.SUBSOURCE_BASE_URL || 'https://api.subsource.net/api/v1',
  },
  // Free plan: 1,000 requests a day (a search is 2, each download 1).
  wyzie: {
    apiKey: process.env.WYZIE_API_KEY || '',
    baseUrl: process.env.WYZIE_BASE_URL || 'https://sub.wyzie.io',
  },
  // The owner's Zimuku & SubHD add-on (no key; empty = not used). On the VPS:
  // http://stremio-zhsubtitle:7000. It scrapes two sites on a title it hasn't
  // cached: measured on the VPS (18 Again S01E04, 2026-12-17) the list took
  // 23 s and a Zimuku file 45 s. Cached answers come back in under 0.1 s.
  zhsub: {
    baseUrl: (process.env.ZHSUB_URL || '').replace(/\/+$/, ''),
    searchTimeoutMs: int(process.env.ZHSUB_TIMEOUT_MS, 45000),
    downloadTimeoutMs: int(process.env.ZHSUB_DOWNLOAD_TIMEOUT_MS, 90000),
  },
  // How many results per provider *per language bucket* to actually download.
  // Downloads are quota-limited on OpenSubtitles, so keep this small.
  maxDownloadsPerProvider: int(process.env.MAX_DOWNLOADS_PER_PROVIDER, 4),
  // OpenSubtitles counts every download against a daily quota (5 anonymous,
  // 100 for an "under dev" consumer), so it gets its own cap.
  maxOpenSubtitlesDownloads: int(process.env.MAX_OPENSUBTITLES_DOWNLOADS, 4),
  // SubDL allows 50 downloads a day on its free plan. Chinese gets up to this
  // many per title; its English is only fetched when OpenSubtitles has none.
  maxSubdlDownloads: int(process.env.MAX_SUBDL_DOWNLOADS, 3),
  // Machine translation for titles with no Chinese subtitle anywhere (not
  // used for Chinese-original titles). DeepL first, Claude when DeepL's
  // allowance is used up or it fails. Neither key set = no translation.
  // A Traditional Chinese result is converted to Simplified unless "false".
  toSimplified: process.env.TO_SIMPLIFIED !== 'false',
  // English lines the Chinese file left out are filled from another human
  // Chinese file of the same video (FILL_GAPS=false turns it off).
  fillGaps: process.env.FILL_GAPS !== 'false',
  translate: {
    deeplKey: process.env.DEEPL_API_KEY || '',
    anthropicKey: process.env.ANTHROPIC_API_KEY || '',
    claudeModel: process.env.TRANSLATE_MODEL || 'claude-haiku-5-5',
    // On-screen signs only one language has get the other one, by Claude, within
    // the same cap. TRANSLATE_SIGNS=false turns it off.
    signs: !/^(false|0|off|no)$/i.test(process.env.TRANSLATE_SIGNS || ''),
    // Lines per request to Claude. Smaller chunks finish sooner (more run at once).
    chunkLines: Math.min(120, Math.max(20, int(process.env.TRANSLATE_CHUNK_LINES, 40))),
    // Spending cap in US$ per calendar month (server time), kept in
    // logs/spend.json. Default 2; 0 = never translate; empty = no limit.
    // Anything that is not a number counts as 0, so a typo can't lift the cap.
    monthlyLimitUsd: (() => {
      const v = process.env.TRANSLATE_MONTHLY_LIMIT_USD;
      if (v === undefined) return 2;
      if (v.trim() === '') return null;
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? n : 0;
    })(),
    // US$ per million tokens (input, output). Source: platform.claude.com/docs/
    // en/about-claude/pricing, checked 2026-12-18 (Haiku 5.5: prompts up to
    // 100,000 tokens, which every request here is). A model not listed is
    // counted at `other`, a deliberately high price, so the cap still holds.
    claudePrices: {
      'claude-haiku-5-5': { input: 0.1, output: 0.5 },
      'claude-sonnet-5-5': { input: 2, output: 10 },
      other: { input: 15, output: 75 },
    },
    // US$ per million characters sent. Source: deepl.com/pro (API Growth plan,
    // extra characters), checked 2026-12-18. A free-plan key (ending ":fx")
    // costs nothing.
    deeplUsdPerMillionChars: 27.5,
  },
  alassPath: process.env.ALASS_PATH || BUNDLED_ALASS,
  // Set CACHE_DIR= (empty) to disable the download cache.
  cacheDir: process.env.CACHE_DIR ?? path.join(DATA_DIR, 'cache'),
  // Finished subtitles served by the add-on.
  resultsDir: process.env.RESULTS_DIR || path.join(DATA_DIR, 'results'),
  logsDir: process.env.LOGS_DIR || path.join(DATA_DIR, 'logs'),
  // Housekeeping: cached downloads older than this are deleted, as are saved
  // subtitles nobody has played for this long; the log is rotated at this size.
  cacheMaxAgeDays: int(process.env.CACHE_MAX_AGE_DAYS, 30),
  resultsMaxAgeDays: int(process.env.RESULTS_MAX_AGE_DAYS, 60),
  logMaxBytes: int(process.env.LOG_MAX_BYTES, 5 * 1024 * 1024),
  port: int(process.env.PORT, 7000),
  // 0.0.0.0 = reachable from other devices on your network; 127.0.0.1 = this PC only.
  host: process.env.HOST || '0.0.0.0',
  // Public address behind a reverse proxy (e.g. https://subs.example.com).
  // Without it, subtitle links are built from the request's Host header.
  publicUrl: (process.env.PUBLIC_URL || '').replace(/\/+$/, ''),
  // Optional secret path segment: when set, the add-on only answers under
  // /<token>/..., so a guessed domain alone can't use your API quotas.
  addonToken: (process.env.ADDON_TOKEN || '').replace(/^\/+|\/+$/g, ''),
  // Language code of the entries. 'zho' is Chinese to Stremio and to Nuvio's
  // language matching (which does not recognise "Chinese-English").
  subtitleLang: SUBTITLE_LANG_IS_CODE ? process.env.SUBTITLE_LANG : 'zho',
  // Title players show for the entry (Nuvio reads `label`); the alternative-
  // timing entry adds " (alt timing)". An older SUBTITLE_LANG that is not a
  // language code (e.g. "Chinese-English") is taken as the label.
  subtitleLabel: process.env.SUBTITLE_LABEL
    || (process.env.SUBTITLE_LANG && !SUBTITLE_LANG_IS_CODE ? process.env.SUBTITLE_LANG : 'Chinese-English'),
  // How long the add-on waits for a fresh search before answering Stremio.
  // Kept short: Nuvio drops answers that arrive late, so the entry is listed
  // right away and the file link serves a placeholder until the search is done.
  answerWaitMs: int(process.env.ANSWER_WAIT_MS, 3000),
  // The same wait for Nuvio's phone apps (user agent "Nuvio/...",
  // "NuvioMobile/..." or "okhttp/..."), which wait 10 s for the list before dropping it.
  answerWaitMobileMs: int(process.env.ANSWER_WAIT_MOBILE_MS, 8000),
  // How long the subtitle file link waits for a running search before
  // returning the "being prepared" placeholder. Players can freeze while
  // waiting, so keep this short.
  subWaitMs: int(process.env.SUB_WAIT_MS, 3000),
  // The links in Nuvio's TV app's list wait longer: it loads a subtitle beside
  // the playing video, gives a download 25 s and tries 3 times (read in its
  // source, 1.1.1). This is one try; see holdFor in bin/server.js.
  subHoldMs: int(process.env.SUB_HOLD_MS, 22000),
  // When an episode's subtitle is done (or played from a saved one), search
  // the next episode in the background so it is ready when it starts. Never
  // machine-translates. PREFETCH_NEXT_EPISODE=false turns it off.
  prefetchNextEpisode: !/^(false|0|off|no)$/i.test(process.env.PREFETCH_NEXT_EPISODE || ''),
  // A third entry with the same subtitle as ASS and a larger Chinese line
  // (src/ass.js). LARGE_CHINESE=false turns it off.
  largeChinese: !/^(false|0|off|no)$/i.test(process.env.LARGE_CHINESE || ''),
  // A "wrong subtitle? try next" entry, which serves the second best
  // subtitle. NEXT_ENTRY=false turns it off.
  nextEntry: !/^(false|0|off|no)$/i.test(process.env.NEXT_ENTRY || ''),
  // Keep hearing-impaired text ("[door slams]", "(laughs)", "JOHN:") in the
  // English line of a merged subtitle. SOUND_TAGS=false removes it.
  soundTags: !/^(false|0|off|no)$/i.test(process.env.SOUND_TAGS || ''),
  httpTimeoutMs: int(process.env.HTTP_TIMEOUT_MS, 20000),
  // A search a player waits for does not wait for the slowest site once enough
  // is there (src/pipeline.js): how much longer the last site's search answer,
  // and the last downloads, are given. What is left behind still loads, and the
  // result is then built once more (src/jobs.js).
  searchGraceMs: int(process.env.SEARCH_GRACE_MS, 6000),
  downloadGraceMs: int(process.env.DOWNLOAD_GRACE_MS, 6000),
  // Take adverts and translator credits out of the finished subtitle and
  // repair mechanical text mistakes (src/clean.js). CLEAN_LINES=false keeps
  // the lines as they are.
  cleanLines: !/^(false|0|off|no)$/i.test(process.env.CLEAN_LINES || ''),
  // Lines stay on screen long enough to read, and small gaps are closed (src/layout.js).
  easyReading: !/^(false|0|off|no)$/i.test(process.env.EASY_READING || ''),
  // Extra entries (src/learn.js), all off unless "true": the subtitle in
  // Traditional Chinese, with pinyin above the Chinese, or with Jyutping.
  entryTraditional: /^(true|1|on|yes)$/i.test(process.env.ENTRY_TRADITIONAL || ''),
  entryPinyin: /^(true|1|on|yes)$/i.test(process.env.ENTRY_PINYIN || ''),
  entryJyutping: /^(true|1|on|yes)$/i.test(process.env.ENTRY_JYUTPING || ''),
  // In the pinyin and Jyutping entries, the meaning of a four-character idiom.
  idiomNotes: /^(true|1|on|yes)$/i.test(process.env.IDIOM_NOTES || ''),
  // The owner's AIOStreams add-on link, asked for the real release name of a
  // scrambled file (src/aiostreams.js). Private: never logged or shown.
  aiostreamsUrl: process.env.AIOSTREAMS_URL || '',
  // Told the title of each better subtitle found (src/watch.js): a plain-text
  // POST, ntfy style. Empty = off. Keep it private; it is never logged.
  notifyUrl: process.env.NOTIFY_URL || '',
  // One Chinese name per character across a show's episodes (src/characters.js).
  // Needs the Anthropic key. CONSISTENT_NAMES=false turns it off.
  consistentNames: !/^(false|0|off|no)$/i.test(process.env.CONSISTENT_NAMES || ''),
  // Among about equal Chinese files, episodes of a season keep the source used
  // before (src/season.js). SAME_SOURCE=false turns it off.
  sameSource: !/^(false|0|off|no)$/i.test(process.env.SAME_SOURCE || ''),
  // Saved Chinese tracks of the YouTube dramas, one <show id>.json.gz per show
  // (src/youtube.js, filled by bin/import-tracks.js).
  tracksDir: process.env.TRACKS_DIR || path.join(DATA_DIR, 'tracks'),
};
