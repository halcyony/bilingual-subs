import { createHash } from 'node:crypto';
import { config } from './config.js';
import { getJson } from './http.js';
import * as opensubtitles from './providers/opensubtitles.js';
import * as subdl from './providers/subdl.js';
import * as assrt from './providers/assrt.js';
import * as wyzie from './providers/wyzie.js';
import * as subsource from './providers/subsource.js';
import * as zhsubtitle from './providers/zhsubtitle.js';
import { cached } from './cache.js';
import { decode } from './encoding.js';
import { parse, toSrt } from './subtitle.js';
import { classify, scriptOf, machineTranslationMarker, splitLangs, tidyScript } from './detect.js';
import { coversTooLittle, hasTooFewLines } from './cover.js';
import { releaseMatch } from './release.js';
import { findRuler as rulerOfCopy } from './ruler.js';
import { measure, rulerCues } from './measure.js';
import { tellsVersion } from './names.js';
import { align, findAlass } from './align.js';
import { scoreCandidate } from './score.js';
import { fillGaps } from './fill.js';
import { seasonPreference } from './season.js';
import { addParts, partMarker } from './parts.js';
import { cleanCues } from './clean.js';
import { readable } from './layout.js';
import { consistentNames } from './characters.js';
import { chineseLines, mergeBilingual, normaliseBilingual } from './merge.js';
import { addTranslations, combineSigns, retime, shiftSigns, textsToTranslate } from './signs.js';
import { absoluteEpisodeOf, distinctiveWords, episodeTitleOf, episodeTitlesMatch, episodeTitleWords, isEpisode, isYouTube, wordCounts, pickEpisodeFiles, runningTotal, videoLabel } from './episode.js';
import { looksLikeSubtitle } from './archive.js';
import { translateCues, translateSigns, translationConfigured, LIMIT_REACHED } from './translate.js';

const PROVIDERS = { opensubtitles, subdl, assrt, wyzie, subsource, zhsubtitle };
const MIN_CUES = 20;
const ALIGN_TOP = 4;
const CHINESE_COUNTRIES = /^(china|hong kong|taiwan|macao|macau)$/i;

// The title lookup gets a short timeout of its own: a search only waits this
// long for it, then goes on without a title.
const META_TIMEOUT_MS = 5000;

async function movieMeta(imdbId, log, type = 'movie') {
  try {
    const res = await getJson(`https://v3-cinemeta.strem.io/meta/${type}/${imdbId}.json`, { timeoutMs: META_TIMEOUT_MS });
    const year = Number.parseInt(String(res.meta?.releaseInfo || res.meta?.year || ''), 10) || null;
    const countries = String(res.meta?.country || '').split(',').map((s) => s.trim()).filter(Boolean);
    // Episodes per season (specials, season 0, left out), for sites that
    // number later seasons by running total (e.g. S2E26 for season 2 episode 2).
    const seasonEpisodeCounts = {};
    for (const v of res.meta?.videos || []) {
      if (v.season > 0) seasonEpisodeCounts[v.season] = (seasonEpisodeCounts[v.season] || 0) + 1;
    }
    return { title: res.meta?.name || null, year, countries, seasonEpisodeCounts };
  } catch (e) {
    log(`[meta] Cinemeta lookup failed: ${e.message}`);
    return { title: null, year: null, countries: [], seasonEpisodeCounts: {} };
  }
}
// The series' Cinemeta meta on its own (src/jobs.js: which episode comes next).
export const seriesMeta = (imdbId, log = console.log) => movieMeta(imdbId, log, 'series');

// Which side of the pair is the film's original dialogue. The original side
// must be human-made; the translated side may fall back to AI/MT.
// Cinemeta has no language field, so this goes by the first-listed country.
const originalSide = (meta) => (CHINESE_COUNTRIES.test(meta.countries[0] || '') ? 'zh' : 'en');
const aiAllowed = (side, orig) => side === 'bilingual' || side !== orig;

const labelSide = (labelLang) => (labelLang === 'en' ? 'en' : labelLang === 'ze' || labelLang === 'zh+en' ? 'bilingual' : 'zh');
const contentSide = (lang) => (lang === 'en' ? 'en' : lang === 'bilingual' ? 'bilingual' : 'zh');

// A provider whose server can't be reached twice in a row is skipped for a
// while, so one dead site doesn't add its timeout to every request. One slow
// answer alone doesn't count: that happens to healthy sites too. Searches that
// ran at the same time (an episode and the next one) count as one. The first
// pause is short; still down after it, the site is left alone for longer.
const SEARCH_TIMEOUT_MS = 6000;
const FIRST_PAUSE_MS = 2 * 60 * 1000;
const DOWN_FOR_MS = 15 * 60 * 1000;
const FAILS_BEFORE_DOWN = 2;
const down = new Map(); // name -> { streak, failedAt, until }; gone once it answers
function noteDown(name, startedAt) {
  const d = down.get(name) || { streak: 0, failedAt: 0, until: 0 };
  if (startedAt < d.failedAt) return;
  d.streak++;
  d.failedAt = Date.now();
  if (d.streak >= FAILS_BEFORE_DOWN) d.until = Date.now() + (d.streak === FAILS_BEFORE_DOWN ? FIRST_PAUSE_MS : DOWN_FOR_MS);
  down.set(name, d);
}
const isNetworkError = (msg) => /timed out|ECONN|ENOTFOUND|EAI_AGAIN|UND_ERR_CONNECT|socket/i.test(msg);

// `trouble` collects everything that went wrong on the way (failed searches,
// failed downloads). It decides how long a "nothing found" is remembered and
// whether a result should be rebuilt soon.
//
// `grace` (optional): { ms, enough(results), keep, late }. Once all sites but
// one have answered and `enough` is true of their results, the last one gets
// `ms` more; then it is left behind and its promise is pushed to `late`. The
// site named `keep` is never left behind.
export async function searchAll(query, log, trouble, grace = null) {
  const entries = Object.entries(PROVIDERS);
  // The clock starts once the title lookup has answered, so a slow Cinemeta
  // doesn't count against the providers waiting for it.
  // A provider may need longer (it exports SEARCH_TIMEOUT_MS).
  const deadline = (ms) => {
    const d = Promise.resolve(query.meta).then(
      () =>
        new Promise((_, reject) => {
          setTimeout(() => reject(new Error(`search timed out after ${ms / 1000}s`)), ms).unref();
        }),
    );
    d.catch(() => {});
    return d;
  };
  const started = Date.now();
  const searches = entries.map(([name, p]) => {
    if (Date.now() < (down.get(name)?.until || 0)) return Promise.reject(new Error('skipped: unreachable recently, retrying later'));
    return Promise.race([p.search(query, log), deadline(p.SEARCH_TIMEOUT_MS || SEARCH_TIMEOUT_MS)]);
  });
  const results = [];
  const take = (s, name, trouble) => {
    if (s.status === 'fulfilled') {
      down.delete(name);
      log(`[${name}] ${s.value.length} results`);
      results.push(...s.value);
    } else {
      const msg = s.reason?.message || String(s.reason);
      trouble.push(`${name} search: ${msg}`);
      if (isNetworkError(msg) && !msg.startsWith('skipped')) noteDown(name, started);
      log(`[${name}] search failed: ${msg}`);
    }
  };
  const settled = grace ? await settledOrLeft(searches, entries, grace) : await Promise.allSettled(searches);
  settled.forEach((s, i) => {
    const name = entries[i][0];
    if (s) return take(s, name, trouble);
    log(`left behind after ${((Date.now() - started) / 1000).toFixed(1)} s: ${name}`);
    // Its answer is logged when it comes; it is not part of this search.
    grace.late.push(searches[i].then(
      (value) => {
        down.delete(name);
        log(`[${name}] ${value.length} results, too late for this result`);
      },
      (reason) => take({ status: 'rejected', reason }, name, []),
    ));
  });
  return results;
}

// Like Promise.allSettled, but the last search still under way may be left out
// (its place stays empty). See searchAll.
function settledOrLeft(searches, entries, { ms, enough, keep }) {
  return new Promise((resolve) => {
    const settled = new Array(searches.length).fill(null);
    let pending = searches.length;
    let timer = null;
    const done = () => {
      clearTimeout(timer);
      resolve([...settled]);
    };
    const arrived = (i, s) => {
      settled[i] = s;
      if (!--pending) return done();
      if (pending > 1 || timer || entries[settled.indexOf(null)][0] === keep) return;
      if (enough(settled.flatMap((x) => x?.value || []))) timer = setTimeout(done, ms);
    };
    searches.forEach((p, i) => p.then(
      (value) => arrived(i, { status: 'fulfilled', value }),
      (reason) => arrived(i, { status: 'rejected', reason }),
    ));
  });
}

// Enough to go on without the last site: a human-made Chinese (or bilingual)
// result and a human-made English one found by IMDb id (only that can become
// the timing reference).
function enoughResults(results, exclude) {
  const human = results.filter((r) => !exclude.includes(r.id) && !r.flags.aiTranslated && !r.flags.machineTranslated && !machineTranslationMarker(r.text, []));
  return human.some((r) => /^(zh|ze)/.test(r.labelLang)) && human.some((r) => r.byId && r.labelLang === 'en');
}

// A subtitle OpenSubtitles found by the player's video hash was made for this
// exact file: it counts as a perfect release match, and among equal scores it
// goes before a file that only matches by name.
function releaseOf(r, release, names) {
  if (r.moviehashMatch) return { score: 1, why: ['video hash match'], hashMatch: true };
  return releaseMatch(release, names);
}
const hashFirst = (a, b) => Boolean(b.release?.hashMatch) - Boolean(a.release?.hashMatch);

// Tag AI/MT results, drop the ones not allowed for this film.
export function prefilter(results, release, orig, log) {
  const kept = [];
  for (const r of results) {
    const marker = r.flags.aiTranslated
      ? 'ai_translated flag'
      : r.flags.machineTranslated
        ? 'machine_translated flag'
        : machineTranslationMarker(r.text, []);
    r.side = labelSide(r.labelLang);
    if (marker && !aiAllowed(r.side, orig)) {
      log(`  discard ${r.id} (${r.labelLang}): AI/MT on the original-language side — ${marker}`);
      continue;
    }
    r.ai = marker || null;
    r.release = releaseOf(r, release, r.releases);
    if (r.moviehashMatch) log(`  hash match: ${r.id}`);
    kept.push(r);
  }
  return kept;
}

// Names/labels that suggest a Chinese+English file. Only used to decide what
// to download first; whether a file is bilingual is decided from its content.
const BILINGUAL_HINT = /中英|双语|雙語|简英|繁英|[简繁簡]体?\s*[&+]\s*英|chs\s*[&+._-]\s*eng|cht\s*[&+._-]\s*eng|bilingual/i;
const downloadPriority = (r) => (r.side === 'bilingual' || BILINGUAL_HINT.test(r.releases.join(' ')) ? 2 : 0) + (r.labelLang === 'zh-cn' ? 1 : 0);

// Pick which results to download: per provider and per label bucket
// (en / zh): likely-bilingual first, then best release match, then popularity.
// `deferred` are fallbacks, fetched only if the first round leaves a gap.
export function selectForDownload(results) {
  const groups = new Map();
  for (const r of results) {
    const key = `${r.provider}/${r.side === 'en' ? 'en' : 'zh'}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const osHasEnglish = results.some((r) => r.provider === 'opensubtitles' && r.side === 'en');
  const picked = [];
  const deferred = [];
  for (const list of groups.values()) {
    list.sort((a, b) => hashFirst(a, b) || downloadPriority(b) - downloadPriority(a) || b.release.score - a.release.score || b.downloads - a.downloads);
    const { provider } = list[0];
    const english = list[0].side === 'en';
    let cap = config.maxDownloadsPerProvider;
    // English is plentiful elsewhere; spend OpenSubtitles quota mostly on Chinese.
    if (provider === 'opensubtitles') cap = english ? Math.min(2, config.maxOpenSubtitlesDownloads) : config.maxOpenSubtitlesDownloads;
    if (provider === 'subdl') cap = english ? Math.min(2, config.maxSubdlDownloads) : config.maxSubdlDownloads;
    if ((provider === 'wyzie' || provider === 'subsource') && english) cap = Math.min(2, cap);
    const chosen = list.slice(0, cap);
    // SubDL's daily quota is small, and English from Wyzie (the same files as
    // OpenSubtitles') and SubSource adds little, so their English is only a
    // fallback for titles where OpenSubtitles has none.
    if (['subdl', 'wyzie', 'subsource'].includes(provider) && english && osHasEnglish) deferred.push(...chosen);
    else picked.push(...chosen);
  }
  return { picked, deferred };
}

// Broadcast files often count from 1:00:00 or 10:00:00. Believed as they are,
// every line comes an hour late. Whole hours are taken off a file whose first
// line comes in the first minutes of a later hour. Second discs and files with
// only the foreign lines may start that late.
const LATE_START_MS = 10 * 60000;
const HOUR_MS = 3600000;
const ENOUGH_TO_JUDGE = 100;
export function fromZero(cues, { name = '', flags } = {}, log = () => {}) {
  const first = cues[0]?.start ?? 0;
  const hours = Math.floor(first / HOUR_MS);
  if (!hours || first % HOUR_MS > LATE_START_MS || cues.length < ENOUGH_TO_JUDGE) return cues;
  if (flags?.foreignPartsOnly || flags?.multiPart || partMarker(name)?.part > 1) return cues;
  log(`  ${name}: counts from ${hours}:00:00, ${hours} h taken off`);
  const back = (list) => list.map((c) => ({ ...c, start: c.start - hours * HOUR_MS, end: c.end - hours * HOUR_MS }));
  const out = back(cues);
  if (cues.signs) out.signs = back(cues.signs).filter((c) => c.end > 0);
  return out;
}

// `ctx`: { release, video, absolute (running-total episode number),
// seasonCount (episodes in this season, when known), trouble, log }.
export async function downloadAndAnalyse(r, ctx) {
  const { release, video, log } = ctx;
  let files;
  try {
    const res = await cached(r.id, async () => {
      const got = await r.download();
      // An error page or "limit reached" notice must not be cached as a subtitle.
      if (got.length && !got.some((f) => looksLikeSubtitle(f.data))) throw new Error('the download is not a subtitle file');
      return got;
    }, { cacheOnly: ctx.cacheOnly });
    files = res.files;
    if (res.hit) log(`  cached  ${r.id}`);
  } catch (e) {
    ctx.trouble.push(`${r.id} download: ${e.message}`);
    log(`  download failed ${r.id}: ${e.message}`);
    return [];
  }
  const all = files.length;
  // Season packs contain every episode; keep the files named for this one.
  if (isEpisode(video)) files = pickEpisodeFiles(files, video.season, video.episode, ctx.absolute, ctx.seasonCount);
  if (files.length !== all) log(`  ${r.id}: ${files.length} of ${all} files are this episode`);
  const out = [];
  for (const f of files) {
    const { text, encoding } = decode(f.data);
    const cues = fromZero(parse(text, f.name), { ...r, name: f.name }, log);
    if (cues.length < MIN_CUES) {
      log(`  skip ${r.id} ${f.name}: only ${cues.length} cues parsed`);
      continue;
    }
    const cls = classify(cues);
    const script = cls.lang === 'zh' || cls.lang === 'bilingual' ? scriptOf(cues.map((c) => c.text).join('\n')) : { script: null, t2sRatio: 0 };
    out.push({
      ...r,
      id: all > 1 ? `${r.id}#${f.name}` : r.id,
      fileName: f.name,
      encoding,
      cues,
      ...(cues.signs ? { signs: cues.signs } : {}),
      lang: cls.lang,
      langStats: cls,
      script: script.script,
      t2sRatio: script.t2sRatio,
      contentMarker: machineTranslationMarker('', cues),
      hash: createHash('sha1').update(cues.map((c) => c.text).join('\n')).digest('hex'),
      release: releaseOf(r, release, [...r.releases, f.name]),
    });
  }
  return out;
}

// A file still loading is waited for when it has the video's hash, or matches
// the release clearly better than every Chinese file already there.
const CLEARLY_BETTER = 0.2;

// Downloads `list` without waiting for its slowest files: once the finished
// ones (with `have`, from earlier rounds) hold a human-made Chinese or
// bilingual file and an English one, the rest get `config.downloadGraceMs`
// more. What is left goes on loading into the download cache; its promises are
// pushed to `late`.
async function downloadWithoutTheSlowest(list, { have, exclude, late, ctx }) {
  const started = Date.now();
  const got = new Array(list.length).fill(null);
  const failed = list.map(() => []);
  const downloads = list.map((r, i) => downloadAndAnalyse(r, { ...ctx, trouble: failed[i] }).then((files) => { got[i] = files; }));
  // The finished human-made files, without excluded ones.
  const finished = () => {
    const files = [...have, ...got.flatMap((f) => f || [])];
    const out = new Set(files.filter((c) => exclude.includes(c.id) || exclude.includes(c.hash)).map((c) => c.hash));
    return files.filter((c) => !out.has(c.hash) && !c.ai && !c.contentMarker);
  };
  await new Promise((resolve, reject) => {
    let timer = null;
    let over = false;
    const done = (e) => {
      clearTimeout(timer);
      if (e) reject(e);
      else resolve();
    };
    const check = () => {
      if (got.every(Boolean)) return done();
      const files = finished();
      const chinese = files.filter((c) => c.lang === 'zh' || c.lang === 'bilingual');
      if (!chinese.length || !files.some((c) => c.lang === 'bilingual' || (c.lang === 'en' && c.byId))) return;
      timer ??= setTimeout(() => {
        over = true;
        check();
      }, config.downloadGraceMs);
      if (!over) return;
      const best = Math.max(...chinese.map((c) => c.release.score));
      // The margin is for rounding in sums of release points.
      const mayLeave = (r, i) => got[i] || (!r.release.hashMatch && r.release.score - best < CLEARLY_BETTER - 1e-9);
      if (list.every(mayLeave)) done();
    };
    check();
    for (const d of downloads) d.then(check, done);
  });
  const left = list.flatMap((r, i) => (got[i] ? [] : [i]));
  if (left.length) {
    ctx.log(`left behind after ${((Date.now() - started) / 1000).toFixed(1)} s: ${left.map((i) => list[i].id).join(', ')}`);
    late.push(...left.map((i) => downloads[i].catch((e) => ctx.log(`  download failed ${list[i].id}: ${e.message}`))));
  }
  ctx.trouble.push(...failed.filter((_, i) => got[i]).flat());
  return got.flatMap((f) => f || []);
}

const pct = (x) => `${(x * 100).toFixed(1)}%`;
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

// The English file whose timing everything is aligned to. Files with only
// the foreign-language parts, or only the first CD of a film, are left out
// when there is anything else. Hearing-impaired files are not passed over:
// their extras are kept or removed when merging (SOUND_TAGS), and a different
// file would move the timing (by 0.33 s for Breaking Bad S01E01).
export function pickEnglishReference(all) {
  return rankEnglish(all)[0] || null;
}

// The order in which English files are preferred as the reference, going by
// their names and lengths.
function rankEnglish(all) {
  const whole = all.filter((c) => !c.flags?.foreignPartsOnly && !c.flags?.multiPart);
  const english = whole.length ? whole : all;
  if (!english.length) return [];
  const med = median(english.map((c) => c.cues.length));
  return [...english].sort(
    (a, b) =>
      Boolean(a.ai) - Boolean(b.ai) ||
      b.release.score - a.release.score ||
      hashFirst(a, b) ||
      Math.abs(a.cues.length - med) - Math.abs(b.cues.length - med) ||
      b.downloads - a.downloads,
  );
}

// ---- the video's own subtitle times, the "ruler" (v0.20, src/ruler.js) ----

const RULER_BUDGET_MS = 30_000;
// How long a search a viewer waits for gives the ruler once all else is ready.
export const RULER_WAIT_MS = 3000;
const MAX_MEASURED = 6;
const GOOD_SHARE = 0.9;
// Under this share a file does not belong to the video, and nothing measure()
// says about its timing is believed. Measured on the server: files of the video
// 0.86 to 1.00, of other titles 0.51 to 0.72 (some with 3 points placed).
const MIN_SHARE = 0.75;
const GATE_ROUNDS = 3;
// As in measure.js: fewer points found say nothing, and this far off is off.
const TRUSTED_POINTS = 3;
const OFF_MS = 500;
// With the ruler late: a reference is better when it covers clearly more.
const BETTER_SHARE = 0.05;
const turn = () => new Promise((resolve) => setImmediate(resolve));

async function measureOnVideo(lines, cues) {
  const m = await measure(lines, cues);
  if (m.share >= MIN_SHARE) return m;
  return { ...m, ok: false, speed: 1, shiftMs: 0, points: m.points.map((p) => ({ ...p, offMs: null })) };
}

// The search for the ruler, started beside the subtitle search.
function startRuler(video, { find, filename, videoSize, log }) {
  const state = { done: false, ruler: null, deadline: null };
  state.promise = Promise.resolve()
    .then(() => find(video, { filename, videoSize, log, budgetMs: RULER_BUDGET_MS }))
    // Only the kind of error: a message could hold an address.
    .catch((e) => {
      log(`ruler: failed (${e?.name || 'error'})`);
      return null;
    })
    .then((ruler) => Object.assign(state, { done: true, ruler }).ruler);
  return state;
}

// The ruler, if it comes within `ms` of the first time it is asked for.
// { ruler, late }: `late` when it is still being read.
async function rulerWithin(state, ms) {
  if (!state.done && ms !== Infinity) {
    state.deadline ??= Date.now() + ms;
    let timer;
    await Promise.race([state.promise, new Promise((resolve) => { timer = setTimeout(resolve, Math.max(0, state.deadline - Date.now())); })]);
    clearTimeout(timer);
    if (!state.done) return { ruler: null, late: true };
  }
  return { ruler: await state.promise, late: false };
}

// The times on screen, as align() takes them; null when there are too few.
function linesOf(ruler, log) {
  if (!ruler?.track) return null;
  try {
    const lines = rulerCues(ruler.track);
    return lines.length >= MIN_CUES ? lines.map((c) => ({ start: c.start, end: c.end, text: 'x' })) : null;
  } catch (e) {
    log(`ruler: unusable (${e?.name || 'error'})`);
    return null;
  }
}

const foundPoints = (m) => m.points.filter((p) => p.offMs !== null);
// How far off each found point would be after the correction measure() names.
const afterCorrection = (m) => foundPoints(m).map((p) => p.offMs + (m.speed - 1) * p.atMs + m.shiftMs);
const fitsCorrected = (m) => {
  const left = afterCorrection(m);
  return left.length >= TRUSTED_POINTS && left.every((ms) => Math.abs(ms) <= OFF_MS);
};
const pointsRight = (m) => foundPoints(m).filter((p) => Math.abs(p.offMs) <= OFF_MS).length;
const moved = (cues, speed, shiftMs) => cues
  .map((c) => ({ ...c, start: Math.max(0, Math.round(c.start * speed + shiftMs)), end: Math.round(c.end * speed + shiftMs) }))
  .filter((c) => c.end > c.start);

// `cues` aligned to the ruler's lines (alass can split at a jump), keeping
// everything but their times. { cues, byMs }.
async function alignedTo(lines, cues) {
  const { cues: aligned } = await align(lines, cues);
  const dropped = cues.length - aligned.length; // only ever from the start
  const by = aligned.map((c, i) => c.start - cues[dropped + i].start);
  return { cues: aligned.map((c, i) => ({ ...cues[dropped + i], start: c.start, end: c.end })), byMs: by.length ? median(by) : 0 };
}

// The human English file that sits best on the ruler: { best, measured }, with
// `measured` holding { file, m } for every file looked at. `best` is null when
// none fits, also after the correction. The best release names are measured
// first, MAX_MEASURED at most.
async function chooseByRuler(english, lines) {
  const measured = [];
  for (const file of rankEnglish(english.filter((c) => !c.ai)).slice(0, MAX_MEASURED)) {
    if (measured.length) await turn();
    const m = await measureOnVideo(lines, file.cues);
    measured.push({ file, m });
    if (m.ok && m.share >= GOOD_SHARE) break;
  }
  const share = (x) => Math.round(x.m.share * 100);
  // Equal shares: right as it is, then a hash match, then the order above.
  const best = measured
    .filter((x) => x.m.ok || fitsCorrected(x.m))
    .sort((a, b) => share(b) - share(a) || Number(b.m.ok) - Number(a.m.ok) || hashFirst(a.file, b.file))[0] || null;
  return { best, measured };
}

// A finished subtitle against the ruler, as it is and, when that is off, once
// corrected (or aligned to the ruler's lines, when one correction cannot help).
// `view`: the cues as they will be served. [{ cues, byMs, m, altered }].
async function onRuler(cues, lines, view, correct) {
  const asIs = { cues, byMs: 0, m: await measureOnVideo(lines, view(cues)), altered: false };
  const { m } = asIs;
  if (!correct || m.ok || foundPoints(m).length < TRUSTED_POINTS) return [asIs];
  await turn();
  let changed;
  if (fitsCorrected(m)) {
    changed = { cues: moved(cues, m.speed, m.shiftMs), byMs: (m.speed - 1) * median(cues.map((c) => c.start)) + m.shiftMs };
  } else {
    try {
      changed = await alignedTo(lines, cues);
    } catch {
      return [asIs];
    }
  }
  return [asIs, { ...changed, m: await measureOnVideo(lines, view(changed.cues)), altered: true }];
}
// Which of several measured versions to serve: a right one, else the most
// points right; a changed one must do better than an unchanged one.
const betterOnRuler = (a, b) => Number(b.m.ok) - Number(a.m.ok) || pointsRight(b.m) - pointsRight(a.m) || Number(a.altered) - Number(b.altered);

const timingOf = (ruler, m) => ({ ruler: ruler.source, ok: m.ok, share: m.share, points: m.points, speed: m.speed });
const describeRuler = (t) => `ruler ${t.ruler}, share ${pct(t.share)}, points ${t.points.map((p) => (p.offMs === null ? '?' : (p.offMs / 1000).toFixed(2))).join(' ')} s: ${t.ok ? 'right' : 'NOT right'}`;

// A translation as it is served: the note that says so once, at the start, then
// the reading layout. `cues` is left as it is.
function finishTranslation(cues, log) {
  const out = [...cues];
  const note = '【机器翻译】';
  if (out.length && out[0].start >= 3000) out.unshift({ start: 0, end: 2500, text: note });
  else if (out.length) out[0] = { ...out[0], text: `${note}${out[0].text}` };
  return readable(out, log);
}

// ---- the words inside the video (v0.21, src/builtin.js, read by jobs.js) ----

// A bilingual file from the sites goes before the video's own two languages
// when it is right on the video and has this share of their lines.
const ENOUGH_LINES = 0.95;
// The video's own Chinese gives way to a site's file that covers clearly more.
const CLEARLY_MORE_LINES = 1.05;

// `text`: { en?: { cues }, zh?: { cues } }, as files like the downloaded ones:
// { en?, zh? }. A side reported as wrong is left out like any file.
function insideFiles(text, exclude, log) {
  const out = {};
  for (const side of ['zh', 'en']) {
    const cues = (text[side]?.cues || []).map((c) => ({ ...c }));
    if (cues.length < MIN_CUES) continue;
    const id = `builtin:${side}`;
    const cls = classify(cues);
    const hash = createHash('sha1').update(cues.map((c) => c.text).join('\n')).digest('hex');
    if (exclude.includes(id) || exclude.includes(hash)) {
      log(`  exclude ${id}`);
      continue;
    }
    if (side === 'en' ? cls.lang !== 'en' : cls.lang !== 'zh' && cls.lang !== 'bilingual') continue;
    const script = side === 'zh' ? scriptOf(cues.map((c) => c.text).join('\n')) : { script: null, t2sRatio: 0 };
    out[side] = {
      id, provider: 'builtin', side, labelLang: side === 'en' ? 'en' : 'zh', byId: true,
      flags: {}, releases: [], downloads: 0, ai: null, hash, cues,
      ...(text[side].signs?.length ? { signs: text[side].signs } : {}),
      lang: cls.lang, langStats: cls, script: script.script, t2sRatio: script.t2sRatio,
      release: { score: 1, why: ['inside the video'], hashMatch: true },
    };
    log(`  keep    ${id} [inside the video]: ${cues.length} cues, lang=${cls.lang}`);
  }
  return out;
}

// The file is taken at its own times: it needs no aligning.
const asItStands = (c) => ({
  ...c,
  aligned: true,
  alignment: { cues: c.cues, timing: { kind: 'in-sync', fixed: true, fpsRatio: 1, driftShare: 0 }, medianShiftMs: 0, method: 'its own times' },
});

// How many of `lines` have Chinese of this file on screen.
function chineseOn(lines, cues) {
  const chinese = cues.filter((c) => /\p{Script=Han}/u.test(c.text)).sort((a, b) => a.start - b.start);
  let from = 0;
  let n = 0;
  for (const l of lines) {
    while (from < chinese.length && chinese[from].end <= l.start) from++;
    if (from < chinese.length && chinese[from].start < l.end) n++;
  }
  return n;
}

// The first human bilingual file from the sites that is right on the video as
// it is and has nearly as many lines as the video's own Chinese.
async function bilingualOnVideo(chinese, lines, count, view) {
  for (const c of chinese) {
    if (c.lang !== 'bilingual' || c.ai || c.flags?.foreignPartsOnly || c.flags?.multiPart || c.cues.length < count * ENOUGH_LINES || hasTooFewLines(c.cues, count)) continue;
    await turn();
    if ((await measureOnVideo(lines, view(c.cues))).ok) return c;
  }
  return null;
}

// The ruler came after the result was made: what to do about it (jobs.js).
// { rebuild, ruler, timing }. A translation (`translation`: its cues before the
// layout) is never rebuilt, as a rebuild does not translate: it is corrected
// here, and `srt` is then what to save instead.
async function judgeLate(state, { served, reference = null, english = [], translation = null, signs = [], easyReading, log }) {
  try {
    const ruler = await state.promise;
    const lines = linesOf(ruler, log);
    if (!lines) {
      log('== Timing: ruler none');
      return { rebuild: false, ruler, timing: null };
    }
    if (translation) {
      const view = (cues) => readable(cues, () => {}, easyReading);
      const winner = (await onRuler(translation, lines, view, true)).sort(betterOnRuler)[0];
      const timing = timingOf(ruler, winner.m);
      log(`== Timing: ${describeRuler(timing)}`);
      return { rebuild: false, ruler, timing, ...(winner.altered ? { srt: toSrt(finishTranslation(winner.cues, log)), signs: retime(signs, translation, winner.cues) } : {}) };
    }
    const timing = timingOf(ruler, await measureOnVideo(lines, served));
    log(`== Timing: ${describeRuler(timing)}`);
    let rebuild = !timing.ok;
    if (!rebuild && english.length) {
      const { best, measured } = await chooseByRuler(english, lines);
      if (best && best.file !== reference) {
        const used = reference && (measured.find((x) => x.file === reference)?.m || await measureOnVideo(lines, reference.cues));
        rebuild = !used || !(used.ok || fitsCorrected(used)) || best.m.share > used.share + BETTER_SHARE;
        if (rebuild) log(`== ${best.file.id} fits the video better than the reference used`);
      }
    }
    return { rebuild, ruler, timing };
  } catch (e) {
    log(`ruler: not checked (${e?.name || 'error'})`);
    return { rebuild: false, ruler: null, timing: null };
  }
}

// No Chinese file fits the English reference: the English one may be the file
// from another cut. The other English files are tried before all Chinese is
// given up (The Legend, 1993: one English file runs 104 minutes, the other
// fits the Chinese within 0.3 s). Returns { reference, fitting } or null.
//  - The other English file may not match the video worse than the reference
//    did: the output follows its timing, and human Chinese for another cut than
//    the video is no better than none.
//  - The Chinese must fit with one constant correction. Fitting only piece by
//    piece is how a wrong title slips through, and each file tried is one more
//    chance for that.
const MAX_OTHER_REFERENCES = 3;
async function otherReference({ reference, english, chinese, log }) {
  let left = english.filter((c) => c !== reference && !c.ai && !c.flags?.foreignPartsOnly && !c.flags?.multiPart);
  for (let i = 0; i < MAX_OTHER_REFERENCES && left.length; i++) {
    const other = pickEnglishReference(left);
    left = left.filter((c) => c !== other);
    if (reference.release.hashMatch && !other.release.hashMatch) continue;
    if (other.release.score < reference.release.score) continue;
    const fitting = [];
    await Promise.all([...chinese].sort((a, b) => b.score - a.score).slice(0, ALIGN_TOP).map(async (c) => {
      try {
        const alignment = await align(other.cues, c.cues);
        if (alignment.timing.kind !== 'drift') fitting.push({ ...c, alignment, aligned: true, rejected: false });
      } catch (e) {
        log(`  align failed ${c.id}: ${e.message}`);
      }
    }));
    if (fitting.length) {
      log(`\n== English reference changed to ${other.id} (${other.cues.length} cues): ${fitting.length} Chinese file(s) fit it, none fit ${reference.id}`);
      return { reference: other, fitting };
    }
  }
  return null;
}

// Films and Blu-rays run at 24 or 23.976 pictures a second. A file made for the
// other speed drifts by 3.6 s an hour, and its name does not tell. When the
// Chinese files agree with each other that the reference runs at the other
// speed, and another human English file runs at theirs, that file becomes the
// reference (God of Gamblers, 1989: the English file named after a remux was
// timed for 23.976, the video and all other files for 24).
//  - Two different Chinese files must say so, and none may side with the
//    reference. The same file in Simplified and Traditional counts once, also
//    when one of them is shifted. A file that needs a shift of more than 10 s
//    is for another version of the video and has no say.
//  - A reference tied to this very video (its hash or its release group) stays.
const FILM_SPEED = 24 / 23.976;
const SAME_SPEED = 0.0003;
const OWN_VERSION_MS = 10000;
async function otherSpeedReference({ reference, english, chinese, alignRest, log }) {
  if (reference.release.hashMatch || reference.release.why?.some((w) => w.startsWith('group='))) return null;
  const fits = (a) => a?.timing.fixed && a.timing.kind !== 'drift' && Math.abs(a.medianShiftMs) <= OWN_VERSION_MS;
  const near = (ratio, wanted) => Math.abs(ratio / wanted - 1) < SAME_SPEED;
  const at = (speed) => chinese.filter((c) => !c.ai && fits(c.alignment) && near(c.alignment.timing.fpsRatio, speed));
  const files = (list) => new Set(list.map((c) => `${c.cues.length}:${Math.round((c.cues.at(-1).start - c.cues[0].start) / 2000)}`)).size;
  for (const speed of [FILM_SPEED, 1 / FILM_SPEED]) {
    if (files(at(speed)) < 2 || at(1).length) continue;
    // Only the most promising files were measured so far; the rest may disagree.
    await alignRest();
    const agree = at(speed);
    if (at(1).length) return null;
    let left = english.filter((c) => c !== reference && !c.ai && !c.flags?.foreignPartsOnly && !c.flags?.multiPart);
    for (let i = 0; i < MAX_OTHER_REFERENCES && left.length; i++) {
      const other = pickEnglishReference(left);
      left = left.filter((c) => c !== other);
      try {
        const a = await align(other.cues, agree[0].cues);
        if (!fits(a) || !near(a.timing.fpsRatio, 1)) continue;
      } catch (e) {
        log(`  align failed ${other.id}: ${e.message}`);
        continue;
      }
      log(`\n== English reference changed to ${other.id} (${other.cues.length} cues): ${files(agree)} Chinese files run at its speed, ${reference.id} is timed for ${speed > 1 ? '23.976' : '24'} pictures a second`);
      return other;
    }
  }
  return null;
}

// The signs of a result (signs.js), both lists already in its timing: `own`
// from the Chinese file, `english` from the English one. Of the Chinese file's
// only those in Chinese count as Chinese; its others stand in where there are
// no English ones. `script` is the Chinese file's.
function signsOf(own = [], english = [], script = null) {
  const zh = own.flatMap((s) => {
    const text = chineseLines(s.text);
    if (!text) return [];
    const own = s.text.split('\n').filter((l) => !chineseLines(l)).join('\n'); // its English, when it has both
    return [{ ...s, text: [config.toSimplified ? tidyScript(text, script) : text, own].filter(Boolean).join('\n') }];
  });
  const en = english.length ? english : own.filter((s) => !chineseLines(s.text));
  return combineSigns(zh, en);
}

// Signs only one language has get the other one, in both lists with one request
// per direction. `pay: false` (a rebuild) only uses what is saved.
async function bothLanguages(lists, { title, log, pay }) {
  const texts = textsToTranslate(lists.flat());
  const [zh, en] = await Promise.all(['zh', 'en'].map((to) => translateSigns(texts[to], { to, title, log, cachedOnly: !pay })));
  return lists.map((list) => addTranslations(list, { zh, en }));
}

// English lines the chosen Chinese file left out, filled from the other human
// Chinese files already downloaded (fill.js). Only files whose timing fits the
// reference are used; one that was not aligned yet is aligned first.
const FILL_FILES = 3;
async function fillFromOthers({ out, best, others, refCues, log }) {
  const usable = others.filter((c) => !c.ai && c.hash !== best.hash && !c.flags?.foreignPartsOnly && !c.flags?.multiPart
    && (config.toSimplified || c.script === best.script));
  // Whole stretches the chosen file lacks come first (parts.js).
  let main;
  ({ cues: out, main } = await addParts({ out, best, others, refCues, log }));
  for (const c of usable.slice(0, FILL_FILES)) {
    try {
      const { cues, timing } = c.alignment || (await align(refCues, c.cues));
      if (timing.kind === 'drift' && !timing.fixed) continue;
      const other = config.toSimplified ? cues.map((q) => ({ ...q, text: tidyScript(q.text, c.script) })) : cues;
      const r = fillGaps(out, main, other);
      if (!r.filled) continue;
      log(`\n  ${r.filled} English line(s) without Chinese filled from ${c.id}`);
      out = r.cues;
      // Only what was used: an unused line must not keep a later file's out.
      main = [...main, ...r.added];
    } catch (e) {
      log(`  not used to fill gaps: ${c.id}: ${e.message}`);
    }
  }
  return out;
}

// The file name says nothing about the version, so `reference` was a guess.
// The next likely English file timed differently from the output (another cut, or a shift)
// gives a second version of the output, for the second entry. The same Chinese
// file is used when it fits, else the best one that does. Null when every
// English file looked at has the output's timing, or no Chinese fits. `skip` is
// the English file the output is known to be timed to.
async function otherVersion({ out, skip, english, chinese, rejected, soundTags, log }) {
  let left = english.filter((c) => c !== skip && !c.ai && !c.flags?.foreignPartsOnly && !c.flags?.multiPart);
  for (let i = 0; i < MAX_OTHER_REFERENCES && left.length; i++) {
    const other = pickEnglishReference(left);
    left = left.filter((c) => c !== other);
    try {
      const { timing, medianShiftMs } = await align(out, other.cues);
      if (timing.kind !== 'drift' && Math.abs(medianShiftMs) < ALT_MIN_MS) continue;
      for (const c of [...chinese.slice(0, ALIGN_TOP), ...rejected.slice(0, ALIGN_TOP)]) {
        const a = await align(other.cues, c.cues);
        // A file the reference rejected must fit with one constant correction
        // (see otherReference).
        if (a.timing.kind === 'drift' && (!a.timing.fixed || rejected.includes(c))) continue;
        const cues = c.lang === 'bilingual' && !coversTooLittle(a.cues, other.cues) ? normaliseBilingual(a.cues) : mergeBilingual(a.cues, other.cues, { soundTags });
        log(`== Second entry: the version of ${other.id} (${other.cues.length} cues) with ${c.id}`);
        const signs = signsOf(retime(c.signs, c.cues, a.cues), other.signs, c.script);
        return { cues: config.toSimplified ? cues.map((q) => ({ ...q, text: tidyScript(q.text, c.script) })) : cues, signs };
      }
    } catch (e) {
      log(`  no second version from ${other.id}: ${e.message}`);
    }
  }
  return null;
}

const normLine = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const MIN_LINES_TO_JUDGE = 20;
const MIN_ENGLISH_MATCH = 0.1;

// Share of some English lines (4+ words) that also occur in the English
// subtitles known to be for this title. Searches by name bring in files for
// other titles; measured on real files, the right title scores 0.38 to 0.91
// and a wrong one 0.00. null = too few lines to judge.
function sharedLines(texts, englishLines) {
  const lines = texts.map(normLine).filter((l) => l.split(' ').length >= 4);
  if (lines.length < MIN_LINES_TO_JUDGE) return null;
  return lines.filter((l) => englishLines.has(l)).length / lines.length;
}

// Release names often carry the episode title ("S09E01.Freddys.Steak.House"),
// and a streaming service may number a season differently from OpenSubtitles.
// When OpenSubtitles' title for the number asked for is known and is another
// episode, the season is searched for the title: found, that number is used
// ({ episode }); else an untitled number whose dialogue holds the title is
// used (findByDialogue); not found, there is no subtitle ({ notFound }), as any file
// would be another episode's. null: nothing to correct (no title in the name,
// title unknown, or it matches).
async function checkEpisodeTitle(results, { imdbId, season, episode, release, meta, log, trouble }) {
  const wanted = episodeTitleOf(release);
  if (!wanted) return null;
  const os = results.filter((r) => r.provider === 'opensubtitles' && r.episodeNumber === episode && (r.seasonNumber == null || r.seasonNumber === season));
  const shows = (extra = []) => [...new Set([meta.title, ...extra].filter(Boolean))];
  const names = shows(os.map((r) => r.showTitle));
  const verdicts = os.map((r) => ({ title: r.episodeTitle, match: episodeTitlesMatch(wanted, r.episodeTitle, names) }));
  if (verdicts.some((v) => v.match === true)) return null;
  const other = verdicts.find((v) => v.match === false);
  if (!other) return null; // unknown: no evidence of a mismatch
  const label = (n) => `S${String(season).padStart(2, '0')}E${String(n).padStart(2, '0')}`;
  let season_ = [];
  // Without the season's list there is no subtitle at all, so it is asked for
  // twice. The files at hand are not used instead: they are of another episode.
  for (let last = false; ; last = true) {
    try {
      season_ = await opensubtitles.seasonEpisodeTitles({ imdbId, season }, log);
      break;
    } catch (e) {
      log(`[opensubtitles] season search failed: ${e.message}`);
      if (last) {
        trouble.push(`opensubtitles season search: ${e.message}`);
        break;
      }
      await new Promise((r) => setTimeout(r, SEASON_RETRY_MS));
    }
  }
  const hit = season_.find((s) => s.episode !== episode && episodeTitlesMatch(wanted, s.title, shows([...names, s.showTitle])) === true);
  if (hit) {
    log(`episode title "${wanted}": ${label(episode)} is "${other.title}", using ${label(hit.episode)}`);
    return { episode: hit.episode };
  }
  // No titled number has it: maybe one OpenSubtitles left untitled does.
  const found = season_.length ? await findByDialogue({ imdbId, season, episode, release, wanted, names, shows, season_, meta, log, trouble }) : null;
  if (found != null) {
    log(`episode title "${wanted}": found by dialogue in ${label(found)}`);
    return { episode: found };
  }
  log(`episode title "${wanted}" not found in season ${season}`);
  return { notFound: true };
}

const SEASON_RETRY_MS = 2000;
const DIALOGUE_DOWNLOADS = 3; // per job, for the dialogue check
const DIALOGUE_SEARCHES = 2 * DIALOGUE_DOWNLOADS;

// Which untitled episode of the season the title belongs to, from the
// dialogue: the title's distinctive words ("Freddy's Steak House" -> freddy,
// steak, house) are counted in one English subtitle per candidate. Candidates
// are the season's numbers with no title on OpenSubtitles (untitled or not in
// its results), nearest to the number asked for first. At most
// DIALOGUE_DOWNLOADS files are fetched; English from other sites is preferred,
// as OpenSubtitles downloads count against its daily quota. Never translates.
// Returns the episode number, or null when none or several match.
async function findByDialogue({ imdbId, season, episode, release, wanted, names, shows, season_, meta, log, trouble }) {
  const words = distinctiveWords(wanted, names);
  if (!words.length) return null;
  const titled = new Set(season_.filter((s) => episodeTitleWords(s.title, shows([...names, s.showTitle])).length).map((s) => s.episode));
  const last = Math.max(meta.seasonEpisodeCounts?.[season] || 0, ...season_.map((s) => s.episode));
  const candidates = Array.from({ length: last }, (_, i) => i + 1)
    .filter((n) => n !== episode && !titled.has(n))
    .sort((a, b) => Math.abs(a - episode) - Math.abs(b - episode) || a - b);
  if (!candidates.length) return null;
  const label = (n) => `S${String(season).padStart(2, '0')}E${String(n).padStart(2, '0')}`;
  log(`episode title "${wanted}": checking the dialogue of untitled ${candidates.map(label).join(', ')} for: ${words.join(', ')}`);
  const scored = [];
  let downloads = 0;
  let searches = 0;
  for (const n of candidates) {
    if (downloads >= DIALOGUE_DOWNLOADS || searches >= DIALOGUE_SEARCHES) break;
    searches++;
    const results = await searchAll({ imdbId, season, episode: n, meta: Promise.resolve(meta) }, log, trouble);
    const english = results
      .filter((r) => r.labelLang === 'en' && !r.flags.aiTranslated && !r.flags.machineTranslated && !machineTranslationMarker(r.text, []))
      .filter((r) => r.episodeNumber == null || r.episodeNumber === n)
      .sort((a, b) => (a.provider === 'opensubtitles') - (b.provider === 'opensubtitles') || b.downloads - a.downloads);
    if (!english.length) {
      log(`  dialogue ${label(n)}: no English subtitle`);
      continue;
    }
    downloads++;
    const video = { imdbId, season, episode: n };
    const files = await downloadAndAnalyse(english[0], { release, video, log, trouble, absolute: runningTotal(meta.seasonEpisodeCounts, season, n), seasonCount: meta.seasonEpisodeCounts?.[season] });
    const lines = files.filter((f) => f.lang === 'en').flatMap((f) => f.cues.map((c) => c.text));
    if (!lines.length) {
      log(`  dialogue ${label(n)}: ${english[0].id} has no English lines`);
      continue;
    }
    const counts = wordCounts(words, lines);
    log(`  dialogue ${label(n)} (${english[0].id}): ${words.map((w) => `${w} ${counts[w]}`).join(', ')}`);
    scored.push({ episode: n, counts });
  }
  return dialogueWinner(words, scored);
}

// The rule (NOTES.md, v0.9-M9): words found in every checked episode are
// dropped (with 2+ episodes checked), as they tell nothing apart. An episode
// qualifies when it holds at least half of the rest (all of them when it is
// the only one checked) and they occur 2+ times in all. The best wins when
// its count is at least twice every other episode's; otherwise none does.
export function dialogueWinner(words, scored) {
  if (!scored.length) return null;
  const use = scored.length >= 2 ? words.filter((w) => !scored.every((s) => s.counts[w] > 0)) : words;
  if (!use.length) return null;
  const rated = scored
    .map((s) => ({ episode: s.episode, found: use.filter((w) => s.counts[w] > 0).length, hits: use.reduce((t, w) => t + s.counts[w], 0) }))
    .sort((a, b) => b.hits - a.hits);
  const [best, next] = rated;
  const need = scored.length >= 2 ? Math.ceil(use.length / 2) : use.length;
  if (best.found < need || best.hits < 2) return null;
  if (next && best.hits < 2 * next.hits) return null;
  return best.episode;
}

// Long-running anime (One Piece, Detective Conan) are filed by absolute
// episode number, often as season 1, so a SxxEyy search finds nothing. Then
// the search is run again as season 1 episode N, N from the release name
// ("One.Piece.S23E10.Episode.1165") or else the running total. Providers see
// `absolute: N` in the query for a search form of their own (OpenSubtitles
// also asks without a season, assrt by title + N). The episode title check is
// not run on these results: anime names rarely carry one. Returns
// { absolute, found }, or null when there is no other number to try.
async function searchByAbsolute({ imdbId, season, episode, release, meta, metaP, log, trouble }) {
  const absolute = absoluteEpisodeOf(release, [meta.title].filter(Boolean)) ?? runningTotal(meta.seasonEpisodeCounts, season, episode);
  if (absolute == null || (season === 1 && absolute === episode)) return null;
  log(`absolute episode ${absolute}: retrying`);
  const found = await searchAll({ imdbId, season: 1, episode: absolute, absolute, meta: metaP }, log, trouble);
  return { absolute, found };
}

export function noSubtitles(trouble, why = '') {
  const e = new Error(`no usable Chinese or bilingual subtitles found${why ? `; ${why}` : ''}`);
  e.code = 'NO_SUBTITLES';
  // "Nothing exists" is only certain when every search and download worked.
  e.transient = trouble.length > 0;
  e.trouble = trouble;
  return e;
}

// Last resort when no Chinese subtitle exists at all: translate the English
// reference, found by IMDb id. Chinese-original titles get this too: the
// Chinese won't be the spoken words, but it beats no two-line subtitle at all
// (an AI Chinese file from a site is still discarded for them). The result is
// rebuilt like a degraded one, so a human Chinese subtitle replaces it once
// one is uploaded; the translation itself is cached.
async function machineTranslated({ english, orig, meta, candidates, trouble, log, onTranslate, translate, soundTags, video, waitRuler, easyReading }) {
  if (!translationConfigured()) return null;
  const reference = pickEnglishReference(english.filter((c) => c.byId));
  if (!reference) return null;
  // translate: false (bin/compare-titles.js) only reports what would be translated.
  if (!translate) {
    log(`\n== Result: would machine-translate ${reference.id} (translation turned off)`);
    return { srt: null, altSrt: null, altShiftMs: null, mode: 'would-translate', chosen: null, reference, candidates, degraded: true, trouble };
  }
  log(`\n== No Chinese subtitle found: machine-translating the English (${reference.id})${orig === 'zh' ? ' although the title is Chinese-original' : ''}`);
  let t;
  try {
    onTranslate?.();
    // A series keeps its names from one episode to the next (src/glossary.js).
    t = await translateCues(reference, { title: meta.title, log, show: isEpisode(video) ? video.imdbId : null });
  } catch (e) {
    // Over the monthly spending cap: ends like "no Chinese found", saying why.
    if (e.code === 'TRANSLATE_LIMIT') { log(`  not translated: ${e.message}`); throw noSubtitles(trouble, LIMIT_REACHED); }
    trouble.push(`translation: ${e.message}`);
    log(`  translation failed: ${e.message}`);
    return null;
  }
  const zh = reference.cues.map((c, i) => ({ start: c.start, end: c.end, text: t.lines[i] })).filter((c) => c.text);
  let out = await consistentNames(mergeBilingual(zh, reference.cues, { soundTags }), { ...video, human: false, log });
  // Timed against the video like any other result.
  const { ruler, late } = await waitRuler();
  const lines = linesOf(ruler, log);
  let timing = null;
  let signs = signsOf([], reference.signs);
  if (lines) {
    const winner = (await onRuler(out, lines, (cues) => readable(cues, () => {}, easyReading), true)).sort(betterOnRuler)[0];
    signs = retime(signs, out, winner.cues);
    out = winner.cues;
    timing = timingOf(ruler, winner.m);
    log(`== Timing: ${describeRuler(timing)}`);
  } else if (!late && ruler !== undefined) log('== Timing: ruler none');
  [signs] = await bothLanguages([signs], { title: meta.title, log, pay: true });
  log(`\n== Result: translated from ${reference.id} by ${t.engine} (${out.length} cues)`);
  return {
    srt: toSrt(finishTranslation(out, log)),
    cues: out,
    ...(signs.length ? { signs } : {}),
    rulerLate: late,
    timing,
    altSrt: null,
    altShiftMs: null,
    mode: 'translated',
    chosen: { ...reference, id: `${reference.id} (${t.engine})`, ai: `machine-translated by ${t.engine}` },
    reference,
    candidates,
    degraded: true,
    trouble,
  };
}

function describeTiming(a) {
  if (!a) return 'not aligned';
  const t = a.timing;
  const fps = Math.abs(t.fpsRatio - 1) > 0.001 ? `, fps ×${t.fpsRatio.toFixed(4)}` : '';
  const what = t.kind === 'drift' ? `drift (${t.fixed ? 'corrected' : 'NOT correctable'}, ${pct(t.driftShare)} of cues moved separately)` : t.kind;
  return `${what}, shift median ${(a.medianShiftMs / 1000).toFixed(2)}s${fps} via ${a.method}`;
}

/**
 * Run the whole pipeline. Returns { srt, chosen, mode, candidates } or throws.
 * `log` receives human-readable progress lines.
 */
// `onTranslate` is called when a machine translation starts (it may cost money).
// `translate: false` never translates (mode 'would-translate' instead);
// `cacheOnly: true` never downloads (files not in the download cache fail as
// "not cached"). Both are for bin/compare-titles.js.
// `exclude`: ids or content hashes of files to leave out, with every file of
// the same content ("wrong subtitle? try next", jobs.js). A result whose id is
// listed is not downloaded, so the next one takes its place.
// `soundTags` overrides config.soundTags for the merged output.
// `mayLeave: true` (a viewer is waiting, jobs.js) goes on without the slowest
// site or downloads once enough is there. The result then has `late`, a promise
// that resolves when what was left behind is done or has failed.
// The video's own subtitle times (the ruler) are read beside the search, when
// AIOStreams is set up; `filename` is the file being played (`release` may be
// its real name instead). `findRuler` is for tests; `ruler` is one found
// before (or null for none). `rulerWaitMs`: how long it is waited for once all
// else is ready. When it comes later, `late` resolves to what judgeLate says.
export async function run(options) {
  let { imdbId, season = null, episode = null, release = null, log = console.log, dump = null, onTranslate = null, translate = true, cacheOnly = false, videoHash = null, videoSize = null, exclude = [], soundTags = config.soundTags, askNames = translate, mayLeave = false, easyReading = config.easyReading } = options;
  if (!/^tt\d+$/.test(imdbId)) throw new Error(`not an IMDb id: ${imdbId}`);
  let video = { imdbId, season, episode };
  const asked = video; // the numbers asked for (the title check may change them)
  const trouble = [];
  // Only assrt needs the title, so the IMDb-based searches start right away.
  const metaP = movieMeta(imdbId, log, isEpisode(video) ? 'series' : 'movie');
  const leaving = mayLeave && !cacheOnly;
  const late = []; // what was left behind, still loading
  const { findRuler = null, filename = release, rulerWaitMs = leaving ? RULER_WAIT_MS : Infinity } = options;
  let rulerState = options.rulerState || null;
  if (!rulerState && options.ruler !== undefined) rulerState = { done: true, ruler: options.ruler, promise: options.ruler };
  if (!rulerState && !cacheOnly && !isYouTube(asked) && (findRuler || config.aiostreamsUrl)) {
    rulerState = startRuler(asked, { find: findRuler || rulerOfCopy, filename, videoSize, log });
  }
  // `ruler` undefined: none was looked for.
  const waitRuler = async () => (rulerState ? rulerWithin(rulerState, rulerWaitMs) : { ruler: undefined, late: false });
  // OpenSubtitles is not left behind when it is needed to check the episode
  // title, or may have a file with the video hash.
  const keep = videoHash || (isEpisode(video) && episodeTitleOf(release)) ? 'opensubtitles' : null;
  const grace = leaving ? { ms: config.searchGraceMs, enough: (r) => enoughResults(r, exclude), keep, late } : null;
  const searchP = searchAll({ imdbId, season, episode, meta: metaP, videoHash, videoSize }, log, trouble, grace);
  const meta = await metaP;
  const orig = originalSide(meta);
  log(`${isEpisode(video) ? 'Episode' : 'Movie'}: ${meta.title || '?'} (${meta.year || '?'})  ${videoLabel(video)}  [${meta.countries.join(', ') || 'country ?'}]`);
  log(`Original language side: ${orig === 'zh' ? 'Chinese' : 'English/other'} — AI/MT files from sites allowed only for ${orig === 'zh' ? 'English' : 'Chinese'} (as a last resort)`);
  if (release) log(`Release: ${release}`);
  if (videoHash) log(`Video hash: ${videoHash}${videoSize ? ` (${videoSize} bytes)` : ''}`);
  log(`Aligner: ${findAlass() ? `alass (${findAlass()})` : 'built-in offset search (alass not found)'}`);

  log('\n== Search');
  let found = await searchP;
  // The release names the episode: make sure the number asked for is it.
  const titleCheck = isEpisode(video) ? await checkEpisodeTitle(found, { imdbId, season, episode, release, meta, log, trouble }) : null;
  if (titleCheck?.notFound) throw noSubtitles(trouble);
  if (titleCheck?.episode != null) {
    episode = titleCheck.episode;
    video = { imdbId, season, episode };
    found = await searchAll({ imdbId, season, episode, meta: metaP, videoHash, videoSize }, log, trouble, grace);
  }
  let absolute = runningTotal(meta.seasonEpisodeCounts, season, episode);
  // Nothing at all under SxxEyy: try the absolute episode number.
  if (isEpisode(video) && !found.length) {
    const retry = await searchByAbsolute({ imdbId, season, episode, release, meta, metaP, log, trouble });
    if (retry) ({ absolute, found } = retry);
  }
  const results = prefilter(found, release, orig, log);

  // Human-made subs first. AI/MT ones are only downloaded for a side that
  // ends up with no human candidate, to save download quota.
  log('\n== Download');
  const ctx = { release, video, log, trouble, cacheOnly, absolute, seasonCount: meta.seasonEpisodeCounts?.[season] };
  const fetchAll = async (list, have = []) => (leaving
    ? downloadWithoutTheSlowest(list, { have, exclude, late, ctx })
    : (await Promise.all(list.map((s) => downloadAndAnalyse(s, ctx)))).flat());
  // An excluded file is left out before the download limits apply. A pack or
  // archive holding one has other files too: it is still fetched (it is in the
  // download cache), without taking one of the limited places.
  const wanted = results.filter((r) => !exclude.includes(r.id));
  const select = (list) => {
    const partly = list.filter((r) => exclude.some((x) => x.startsWith(`${r.id}#`)));
    const { picked, deferred } = selectForDownload(list.filter((r) => !partly.includes(r)));
    return { picked: [...partly, ...picked], deferred };
  };
  const { picked: human, deferred } = select(wanted.filter((r) => !r.ai));
  log(`  downloading ${human.length} human-made of ${results.length}`);
  let analysed = await fetchAll(human);
  if (deferred.length && !analysed.some((c) => c.lang === 'en')) {
    log(`  no English subtitle from the first round, trying ${deferred.length} more from SubDL`);
    analysed = analysed.concat(await fetchAll(deferred, analysed));
  }
  const excludedHashes = () => new Set(analysed.filter((c) => exclude.includes(c.id) || exclude.includes(c.hash)).map((c) => c.hash));
  // Excluded content does not count as having that side.
  const hasHuman = (side) => {
    const out = excludedHashes();
    return analysed.some((c) => !out.has(c.hash) && !c.contentMarker && (side === 'zh' ? c.lang === 'zh' || c.lang === 'bilingual' : c.lang === 'en'));
  };
  const needSides = ['zh', 'en'].filter((side) => !hasHuman(side) && aiAllowed(side, orig));
  const aiPool = wanted.filter((r) => r.ai && (needSides.includes(r.side) || (r.side === 'bilingual' && needSides.includes('zh'))));
  if (aiPool.length) {
    const ai = select(aiPool);
    const aiPicked = [...ai.picked, ...ai.deferred];
    log(`  no human ${needSides.join('/')} subtitle — falling back to ${aiPicked.length} AI/MT one(s)`);
    analysed = analysed.concat(await fetchAll(aiPicked, analysed));
  }

  log('\n== Analyse (content-based)');
  const seen = new Set();
  const candidates = [];
  const excluded = excludedHashes();
  for (const c of analysed) {
    const tag = `${c.id} [${c.provider}, label=${c.labelLang}]`;
    const desc = `${c.encoding}, ${c.cues.length} cues, lang=${c.lang}${c.script ? `, ${c.script} (t2s ${pct(c.t2sRatio)})` : ''}`;
    if (excluded.has(c.hash)) {
      log(`  exclude ${tag}: ${desc}`);
      continue;
    }
    // The same English text timed for another speed is not the same file: it may
    // be the one that fits the video (otherSpeedReference).
    const same = c.lang === 'en' ? `${c.hash}:${Math.round((c.cues.at(-1).start - c.cues[0].start) / 2000)}` : c.hash;
    if (seen.has(same)) {
      log(`  dup     ${tag}: ${desc}`);
      continue;
    }
    seen.add(same);
    if (c.lang === 'other') {
      const why = c.langStats.garbled
        ? `not real Chinese — only ${pct(c.langStats.commonShare)} common characters (wrong encoding or mislabeled language)`
        : `zh ${pct(c.langStats.zhCues)}, en ${pct(c.langStats.enCues)} of cues`;
      log(`  ignore  ${tag}: ${c.encoding}, ${c.cues.length} cues (${why})`);
      continue;
    }
    if (c.contentMarker) {
      if (!aiAllowed(contentSide(c.lang), orig)) {
        log(`  discard ${tag}: AI/MT marker "${c.contentMarker}" on the original-language side`);
        continue;
      }
      c.ai = c.ai || c.contentMarker;
    }
    log(`  keep    ${tag}: ${desc}${c.ai ? `  [AI/MT: ${c.ai}]` : ''}`);
    candidates.push(c);
  }
  if (dump) await dump(candidates);

  let english = candidates.filter((c) => c.lang === 'en');
  let chinese = candidates.filter((c) => c.lang === 'zh' || c.lang === 'bilingual');
  // English found by IMDb id is certain to be this title's. It is the anchor:
  // anything found by name (which brings in other titles) must share dialogue
  // with it, and only anchored English may become the timing reference.
  const anchor = english.filter((c) => c.byId);
  if (anchor.length) {
    const englishLines = new Set(anchor.flatMap((c) => c.cues.map((q) => normLine(q.text))));
    const sameTitle = (c, texts) => {
      const match = sharedLines(texts, englishLines);
      if (match === null || match >= MIN_ENGLISH_MATCH) return true;
      log(`  reject  ${c.id}: its English lines don't match this title's English subtitles (${pct(match)} in common)`);
      return false;
    };
    english = english.filter((c) => c.byId || sameTitle(c, c.cues.map((q) => q.text)));
    chinese = chinese.filter((c) => c.lang !== 'bilingual' || sameTitle(c, c.cues.map((q) => splitLangs(q.text).en)));
  } else if (english.length) {
    // Nothing to check it against, so it can't be trusted as a reference.
    log(`  English was only found by name search (${english.length} file(s)): not used as the timing reference`);
    english = [];
  }
  // Text read from inside this copy (options.builtin) has the video's own
  // times, so it joins only when those are known.
  let inside = {};
  let offered = null; // the sides there were, for the saved result
  let videoLines = null;
  let preferred = null; // the Chinese file that goes first because of it
  let englishFits = null; // a downloaded English file belongs to the video
  // Timed as it will be served (adverts out, lines held longer).
  const view = (cues) => readable(config.cleanLines ? cleanCues(cues).cues : cues, () => {}, easyReading);
  if (options.builtin) {
    // Chinese from inside the video saves a translation: worth the wait.
    if (!chinese.length && options.builtin.zh && rulerState) await rulerState.promise;
    const { ruler } = await waitRuler();
    videoLines = ruler?.source === 'own' ? linesOf(ruler, () => {}) : null;
    if (videoLines) {
      offered = Object.keys(options.builtin).sort().join('+');
      inside = insideFiles(options.builtin, exclude, log);
    }
    if (inside.zh?.lang === 'zh' && inside.en) {
      const site = await bilingualOnVideo(chinese, videoLines, inside.zh.cues.length, view);
      if (site) {
        log(`== Inside the video: not used, ${site.id} has both languages and is right on the video`);
        inside = {};
        preferred = asItStands(site);
        chinese = [preferred, ...chinese.filter((c) => c !== site)];
      }
    }
    if (inside.zh) {
      preferred = asItStands(inside.zh);
      chinese = [preferred, ...chinese];
    }
    candidates.push(...Object.values(inside));
  }

  // Before translating or giving up, what was left behind is waited for and
  // the search run again with everything.
  const lastResort = async () => {
    if (late.length) {
      log('== Nothing usable without what was left behind: waiting for it');
      await Promise.allSettled(late);
      return run({ ...options, mayLeave: false, rulerState, rulerWaitMs });
    }
    const translated = await machineTranslated({ english, orig, meta, candidates, trouble, log, onTranslate, translate, soundTags, video, waitRuler, easyReading });
    if (!translated) throw noSubtitles(trouble);
    if (!translated.srt) return translated;
    const { cues, rulerLate, ...result } = translated;
    if (rulerLate) result.late = judgeLate(rulerState, { translation: cues, signs: result.signs, easyReading, log });
    return result;
  };
  if (!chinese.length) return lastResort();

  // With the ruler, the reference is chosen by how it sits on the video.
  const first = await waitRuler();
  const lines = linesOf(first.ruler, log);
  let ruled = Boolean(lines);
  if (first.late) log('== Timing: ruler not read yet, checked afterwards');
  else if (!lines && first.ruler !== undefined) log('== Timing: ruler none');

  let reference = null;
  let referenceFile = null; // the reference as downloaded
  let refCues = null; // English lines for scoring and merging
  let alignTo = null; // what the Chinese files are aligned to
  // Does a two-language file cover only part of the title? Judged by time once
  // it is aligned, by its number of lines when that failed or there is no
  // English file. An English half says nothing about the whole title.
  const mostLines = Math.max(0, ...chinese.filter((c) => !c.ai && c.byId).map((c) => c.cues.length));
  const isPartial = (c) => {
    if (!reference && !ruled) return hasTooFewLines(c.cues, mostLines);
    if (!c.aligned || !alignTo) return false;
    return c.alignment ? coversTooLittle(c.alignment.cues, refCues || alignTo) : hasTooFewLines(c.cues, (refCues || alignTo).length);
  };
  const wholeBilingual = () => chinese.find((c) => c.lang === 'bilingual' && !hasTooFewLines(c.cues, mostLines));
  const englishOfBilingual = (bi) => bi.cues.map((c) => ({ ...c, text: splitLangs(c.text).en })).filter((c) => c.text);
  const describeReference = () => `${reference.id} (${reference.cues.length} cues, release ${reference.release.score.toFixed(2)} ${reference.release.why?.join(' ') || ''})${reference.ai ? ' [AI/MT]' : ''}`;
  const referenceByName = () => {
    reference = referenceFile = pickEnglishReference(english);
    refCues = reference?.cues || null;
    if (reference) {
      log(`\n== English reference: ${describeReference()}`);
    } else {
      const bi = wholeBilingual();
      if (bi) {
        refCues = englishOfBilingual(bi);
        log(`\n== English reference: none found; using English lines of ${bi.id}`);
      } else {
        log('\n== English reference: none found; timing and completeness not scored');
      }
    }
    alignTo = refCues;
  };
  // False when the video's lines are not to be believed: nothing changes then.
  const referenceByRuler = async () => {
    const useInside = (why) => {
      reference = referenceFile = inside.en;
      alignTo = refCues = reference.cues;
      log(`\n== English reference: ${reference.id} (${reference.cues.length} cues), ${why}`);
      return true;
    };
    // Both languages are inside the video: they are put together.
    if (inside.en && inside.zh?.lang === 'zh') return useInside('the English inside the video, beside its Chinese');
    const { best, measured } = await chooseByRuler(english, lines);
    englishFits = measured.some((x) => x.m.share >= MIN_SHARE);
    if (inside.en && !inside.zh && !englishFits) return useInside('the English inside the video: no downloaded English fits');
    if (best) {
      referenceFile = best.file;
      reference = { ...best.file, cues: moved(best.file.cues, best.m.speed, best.m.shiftMs) };
      alignTo = refCues = reference.cues;
      log(`\n== English reference: ${describeReference()}, fits the video (share ${pct(best.m.share)}, moved by ${(best.m.shiftMs / 1000).toFixed(2)}s, speed ${best.m.speed.toFixed(4)})`);
      return true;
    }
    // None fits: the video's own lines are the reference, and the English text
    // is aligned to them as well. That forces any file onto them, so the result
    // of it has to fit, or these are not this video's lines.
    const file = pickEnglishReference(english);
    const bi = file ? null : wholeBilingual();
    const source = file?.cues || (bi && englishOfBilingual(bi)) || null;
    let text = null;
    let m = null;
    try {
      ({ cues: text } = await alignedTo(lines, source || chinese[0].cues));
      m = await measureOnVideo(lines, text);
    } catch (e) {
      log(`  align failed ${(file || bi || chinese[0]).id}: ${e.message}`);
    }
    if (!m || !(m.ok || fitsCorrected(m))) {
      log("\n== No file fits the video's own lines: they are not used");
      return false;
    }
    alignTo = lines;
    referenceFile = file;
    refCues = source ? text : null;
    reference = file && { ...file, cues: text };
    log(`\n== No English file fits the video: aligning to the video's own lines${file ? `, ${file.id} too` : ''}`);
    return true;
  };

  const rejected = [];
  const rescore = (c) => {
    c.partial = c.lang === 'bilingual' && isPartial(c);
    const s = scoreCandidate(c, { refCueCount: (refCues || alignTo)?.length });
    c.score = s.total;
    c.breakdown = s.breakdown;
  };
  const alignOne = async (c) => {
    c.aligned = true;
    try {
      c.alignment = await align(alignTo, c.cues);
    } catch (e) {
      log(`  align failed ${c.id}: ${e.message}`);
    }
    // Timing that still doesn't fit a real English subtitle after alignment
    // means another cut or another title: out of sync either way. Measured
    // on real files, the right title never ends up here and a wrong one
    // does nine times in ten.
    const t = c.alignment?.timing;
    if ((reference || ruled) && t?.kind === 'drift' && !t.fixed) {
      c.rejected = true;
      rejected.push(c);
      log(`  reject  ${c.id}: timing can't be matched to the English subtitle (another cut or title)`);
    }
    rescore(c);
  };
  const settle = () => {
    chinese = chinese.filter((c) => !c.rejected);
    chinese.sort((a, b) => b.score - a.score || hashFirst(a, b));
  };
  // Alignment is the slow part, so only the most promising few are aligned;
  // if an unaligned one still ends up on top, it gets aligned before it wins.
  const alignBest = async () => {
    await Promise.all(chinese.slice(0, ALIGN_TOP).map(alignOne));
    settle();
    while (chinese.length && !chinese[0].aligned) {
      await alignOne(chinese[0]);
      settle();
    }
  };
  // Everything is measured again, after the reference changed.
  const startAgain = () => {
    for (const c of chinese) Object.assign(c, { aligned: false, alignment: undefined, rejected: false });
    chinese.forEach(rescore);
    settle();
  };
  // Of the video's own Chinese and the sites' files: theirs when it covers
  // clearly more of the lines.
  const putFirst = async () => {
    if (!preferred || !chinese.includes(preferred)) return;
    let first = preferred;
    // With both languages inside the video, they stay together.
    if (inside.zh && !(inside.en && inside.zh.lang === 'zh')) {
      const against = refCues || lines;
      const least = chineseOn(against, preferred.cues) * CLEARLY_MORE_LINES;
      for (const c of chinese.filter((x) => x !== preferred && !x.ai)) {
        if (!c.aligned) await alignOne(c);
        if (c.rejected || chineseOn(against, c.alignment?.cues || c.cues) < least) continue;
        log(`  ${c.id} covers clearly more lines than the Chinese inside the video`);
        first = c;
        break;
      }
      settle();
    }
    chinese = [first, ...chinese.filter((c) => c !== first)];
  };
  const scoreAll = async () => {
    chinese.forEach(rescore);
    chinese.sort((a, b) => b.score - a.score || hashFirst(a, b));
    if (alignTo) await alignBest();
  };

  if (ruled) ruled = await referenceByRuler();
  // The video's lines were not believed: nothing from inside it is used.
  if (!ruled && (inside.zh || inside.en)) {
    chinese = chinese.filter((c) => c.provider !== 'builtin');
    inside = {};
    preferred = null;
    if (!chinese.length) return lastResort();
  }
  if (!ruled) referenceByName();
  log('\n== Score');
  await scoreAll();
  const speedReference = !ruled && reference && await otherSpeedReference({
    reference,
    english,
    chinese,
    alignRest: () => Promise.all(chinese.filter((c) => !c.aligned && !c.ai).map(alignOne)),
    log,
  });
  if (speedReference) {
    reference = referenceFile = speedReference;
    alignTo = refCues = reference.cues;
    // Files the first reference refused too.
    chinese = [...chinese, ...rejected.splice(0)];
    startAgain();
    await alignBest();
  } else settle();
  if (!chinese.length && reference && !ruled) {
    const other = await otherReference({ reference, english, chinese: rejected, log });
    if (other) {
      reference = referenceFile = other.reference;
      alignTo = refCues = reference.cues;
      chinese = other.fitting;
      chinese.forEach(rescore);
      settle();
    }
  }
  if (!chinese.length) return lastResort();
  // Among about equal files, the source of the season's other episodes (season.js).
  const sameSeason = await seasonPreference(asked);
  if (alignTo) {
    await Promise.all(sameSeason.worthAligning(chinese).map(alignOne));
    settle();
  }
  chinese = sameSeason.prefer(chinese, log);
  await putFirst();
  for (const c of chinese) {
    const b = c.breakdown;
    log(`  ${String(c.score).padStart(5)}  ${c.id}`);
    log(`         bilingual ${b.bilingual} + release ${b.release} + timing ${b.timing} + completeness ${b.completeness} + simplified ${b.simplified}${b.ai ? ` + AI/MT ${b.ai}` : ''}`);
    log(`         ${c.lang}/${c.script}, ${c.cues.length} cues${refCues ? ` vs ref ${refCues.length}` : ''}; release: ${c.release.why?.join(' ') || 'none'}; ${describeTiming(c.alignment)}`);
  }

  // The subtitle made with one Chinese file.
  const build = async (best) => {
    let out;
    let mode;
    // Where the output sits relative to the English reference's timing: 0 unless
    // a bilingual file is kept in its own (shifted) timing below.
    let outOffsetMs = 0;
    // The Chinese file's times as used, for its signs.
    let used = best.alignment?.cues || best.cues;
    // One that covers only part of the title lends its Chinese, like any
    // Chinese file: the English comes from the English file, the rest from others.
    const lends = best.partial && reference && refCues && (!best.alignment || best.alignment.timing.fixed);
    if (lends) log('\n  the two-language file covers only part of the title: its Chinese is used with the English file');
    if (best.lang === 'bilingual' && !lends) {
      mode = 'bilingual';
      let cues = best.cues;
      const t = best.alignment?.timing;
      // Re-time only against a real English file that matches the release at
      // least as well — otherwise the bilingual file may be the one in sync.
      // With the video's own times there is nothing to guess.
      if (t && t.kind !== 'in-sync' && t.fixed && (ruled || (reference && reference.release.score >= best.release.score))) {
        cues = best.alignment.cues;
        log(`\n  re-timed bilingual file to the English reference (${t.kind})`);
      } else if (t && t.kind !== 'in-sync') {
        log(`\n  bilingual file timing left as is (${t.kind}${t.fixed ? '' : ', not correctable'}; English reference is not a better release match)`);
        outOffsetMs = -best.alignment.medianShiftMs;
      }
      used = cues;
      out = normaliseBilingual(cues);
    } else if (refCues) {
      mode = 'merged';
      out = mergeBilingual(best.alignment?.cues || best.cues, refCues, { soundTags });
      if (config.fillGaps && reference) out = await fillFromOthers({ out, best, others: chinese.filter((c) => c !== best), refCues, log });
    } else {
      mode = 'chinese-only';
      out = best.alignment?.cues || best.cues;
    }
    // Simplified files already score higher; when the best one is Traditional
    // anyway, show it in Simplified (TO_SIMPLIFIED=false keeps it as it is).
    // A Simplified file's Traditional lines are converted one by one.
    if (config.toSimplified) {
      out = out.map((c) => ({ ...c, text: tidyScript(c.text, best.script) }));
      if (best.script === 'traditional') log('\n  converted from Traditional to Simplified Chinese');
    }
    // The signs of the English file in use, else of the video's own English
    // track, in the output's timing.
    let english = referenceFile?.signs && reference ? retime(referenceFile.signs, referenceFile.cues, reference.cues) : [];
    if (!english.length) english = inside.en?.signs || [];
    const signs = signsOf(retime(best.signs, best.cues, used), shiftSigns(english, outOffsetMs), best.script);
    return { best, out, mode, outOffsetMs, signs };
  };

  // With a ruler the finished subtitle is measured before it is served; one
  // that is not right gives the next Chinese file a turn.
  let built;
  let timing = null;
  if (!lines) built = await build(chinese[0]);
  else {
    const tried = [];
    let rounds = 0;
    for (const c of chinese) {
      if (rounds >= GATE_ROUNDS) break;
      if (ruled && !c.aligned) await alignOne(c);
      if (c.rejected) continue;
      rounds++;
      const made = await build(c);
      const versions = await onRuler(made.out, lines, view, ruled);
      tried.push(...versions.map((v) => ({ ...v, made })));
      if (!ruled || versions.some((v) => v.m.ok)) break;
      log(`  ${c.id}: not right on the video`);
    }
    const winner = tried.sort(betterOnRuler)[0];
    built = { ...winner.made, out: winner.cues, outOffsetMs: winner.made.outOffsetMs + winner.byMs, signs: retime(winner.made.signs, winner.made.out, winner.cues) };
    if (winner.altered) log(`== Corrected to the video's own times (moved by ${(winner.byMs / 1000).toFixed(2)}s at the middle)`);
    timing = timingOf(first.ruler, winner.m);
    log(`== Timing: ${describeRuler(timing)}`);
  }
  const { best, mode, out, outOffsetMs } = built;
  log(`\n== Result: ${mode} from ${best.id}${mode === 'merged' && reference ? ` + ${reference.id}` : ''} (${out.length} cues)${best.ai ? ' — contains AI/MT translation' : ''}`);

  if (inside.zh || inside.en) {
    const used = [best.id === 'builtin:zh' && 'Chinese', reference?.id === 'builtin:en' && mode === 'merged' && 'English'].filter(Boolean);
    log(`== Inside the video: ${used.length ? `${used.join(' and ')} used` : 'not used'}`);
  }

  const alt = alternateTiming(chinese, outOffsetMs) || farFromReference(outOffsetMs, best);
  const guess = Boolean(release) && !tellsVersion(release) && Boolean(reference) && !reference.release.hashMatch;
  if (guess) log('== The file name does not say which version this is: the timing is a guess');
  const second = guess ? await otherVersion({ out, skip: mode === 'merged' ? referenceFile : null, english, chinese, rejected, soundTags, log }) : null;
  if (alt && !second) log(`== Alternative timing: ${(alt.shiftMs / 1000).toFixed(2)}s (${alt.support} other subtitle file${alt.support > 1 ? 's' : ''} use it)`);
  // Adverts, credits and text mistakes out of what is served (src/clean.js).
  const tidy = (cues) => {
    if (!config.cleanLines) return cues;
    const r = cleanCues(cues);
    if (r.removed || r.cut) log(`== Adverts and credits: ${r.removed} cue(s) removed, ${r.cut} trimmed`);
    return r.cues;
  };
  // One Chinese name per character (src/characters.js); `translate: false` searches never ask,
  // except for the next episode prepared ahead (`askNames`).
  const names = { ...video, log, human: !best.ai, script: config.toSimplified ? null : best.script };
  const shown = readable(await consistentNames(tidy(out), { ...names, ask: askNames }), log, easyReading);
  const shownSecond = second && readable(await consistentNames(tidy(second.cues), { ...names, ask: false }), undefined, easyReading);
  // Adverts and credits come as signs too.
  const tidySigns = (list) => (config.cleanLines && list.length ? cleanCues(list).cues : list);
  const [signs, secondSigns] = await bothLanguages([tidySigns(built.signs), second ? tidySigns(second.signs) : []], { title: meta.title, log, pay: askNames && !cacheOnly }); // also for the next episode prepared ahead: a tenth of a cent, and it will be played from there
  const altSigns = second ? secondSigns : alt ? shiftSigns(signs, alt.shiftMs) : [];
  if (signs.length) log(`== Signs: ${signs.length} kept apart from the dialogue`);
  // Built once more when a site left behind has answered, or when the ruler,
  // come late, says so.
  let after = null;
  if (first.late) {
    const verdict = judgeLate(rulerState, { served: shown, reference: referenceFile, english, log });
    after = late.length ? Promise.all([verdict, Promise.allSettled(late)]).then(([v]) => ({ ...v, rebuild: true })) : verdict;
  } else if (late.length) {
    const settled = Promise.allSettled(late);
    // The ruler already found goes with the rebuild.
    after = rulerState ? settled.then(() => ({ rebuild: true, ruler: first.ruler })) : settled;
  }
  return {
    srt: toSrt(shown),
    ...(signs.length ? { signs } : {}),
    ...(altSigns.length ? { altSigns } : {}),
    timing,
    altSrt: second ? toSrt(shownSecond) : alt ? toSrt(shown.map((c) => ({ ...c, start: c.start + alt.shiftMs, end: c.end + alt.shiftMs }))) : null,
    altShiftMs: second ? null : alt?.shiftMs ?? null,
    mode,
    chosen: best,
    reference,
    candidates,
    // Something failed on the way (a search or a download), so a better
    // result may be possible later.
    degraded: trouble.length > 0,
    trouble,
    ...(after ? { late: after } : {}),
    ...(offered ? { builtin: offered } : {}),
    ...(englishFits === null ? {} : { englishFits }),
  };
}

// Subtitle files for the same title often come in two timing groups (web vs
// Blu-ray releases are commonly ~1 s apart), and the add-on can't tell which
// one the viewer's video matches. When other files agree on a constant shift
// from the output, offer the output shifted to their timing as a second entry.
const ALT_MIN_MS = 400;
const ALT_MAX_MS = 15000;
// Shifts this close together count as the same timing (1.0 s and 1.1 s are
// one release group measured slightly differently).
const ALT_SAME_MS = 200;
// A two-language file left in its own timing far from the English one: more
// than the files of two releases ever differ, so the English timing is offered.
// Not for a difference in speed, which one shift can't take away.
export const farFromReference = (outOffsetMs, best) =>
  Math.abs(outOffsetMs) > ALT_MAX_MS && best.alignment?.timing.kind === 'offset' && best.alignment.timing.fixed
    && Math.abs(best.alignment.timing.fpsRatio - 1) <= 0.001
    ? { shiftMs: -Math.round(outOffsetMs / 100) * 100, support: 1 }
    : null;
export function alternateTiming(candidates, outOffsetMs) {
  const shifts = [];
  for (const c of candidates) {
    const a = c.alignment;
    if (!a || a.timing.kind !== 'offset' || Math.abs(a.timing.fpsRatio - 1) > 0.001) continue;
    const shift = -a.medianShiftMs - outOffsetMs; // this file's own timing vs the output
    if (Math.abs(shift) < ALT_MIN_MS || Math.abs(shift) > ALT_MAX_MS) continue;
    shifts.push(shift);
  }
  let best = null;
  for (const s of shifts) {
    const near = shifts.filter((x) => Math.abs(x - s) <= ALT_SAME_MS);
    if (!best || near.length > best.support) {
      best = { shiftMs: Math.round(median(near) / 100) * 100, support: near.length };
    }
  }
  return best;
}
