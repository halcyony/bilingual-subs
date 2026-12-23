// The same subtitle source through a season (v0.15-M2): when a file from the
// source used for earlier episodes is about as good as the best one, it is
// used, so names, wording and timing do not jump between episodes.
//
// logs/seasons.json: { "<imdbId>:<season>": [{ episode, id, hash, provider,
// uploader, groups, tags, at }] }, the last KEEP_EPISODES episodes saved.
// Records of files reported as wrong (logs/verdicts.json) are kept besides,
// as they say which source not to prefer.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { videoKey, isEpisode } from './episode.js';
import { features } from './release.js';
import { WEIGHTS } from './score.js';

// How far below the best score (src/score.js) a same-source file may be. A
// tenth of the completeness weight: up to 10% difference in the number of
// lines, or about a second more of a constant delay (which is corrected
// anyway). It is far below every other criterion (Simplified 50, timing 200,
// release 400, bilingual 1000), so none of those is given up for the source.
export const MARGIN = WEIGHTS.completeness / 10;
const KEEP_EPISODES = 3;
const MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000;
const EXTRA_ALIGN = 2;

const file = () => path.join(config.logsDir, 'seasons.json');
const seasonKey = (video) => `${video.imdbId}:${video.season}`;

async function readJson(name) {
  try {
    const all = JSON.parse(await readFile(name, 'utf8'));
    return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
  } catch {
    return {}; // no file, or a broken one: no preference
  }
}
const readVerdicts = () => readJson(path.join(config.logsDir, 'verdicts.json'));
const reportsFor = (verdicts, video, episode) => verdicts[videoKey({ ...video, episode })] || [];
const isReported = (verdicts, video, r) =>
  reportsFor(verdicts, video, r.episode).some((v) => v.id === r.id || (Boolean(v.hash) && v.hash === r.hash));

const fresh = (list) => (Array.isArray(list) ? list.filter((r) => r && Date.now() - r.at < MAX_AGE_MS) : []);

// Endings of a subtitle's name that say its language, not who made it.
const LANG_SUFFIX = /([.\s_&+-](chs|cht|chn|eng|en|zh|zho|chi|sc|tc|gb|big5|hans|hant|zh[-_](cn|tw|hk|hans|hant)|default|forced|sdh|cc))+$/i;
// Words in a [bracketed] tag that name a language, format or site, not a
// translator. The Chinese characters are those of BILINGUAL_HINT (pipeline.js).
const NOT_A_TAG = /^(chs|cht|chn|eng|en|zh|cn|tw|hk|sc|tc|gb|big5|chinese|english|bilingual|simplified|traditional|sub|subs|subtitle|subtitles|srt|ass|zimuku|subhd|assrt|subdl|opensubtitles|subsource|wyzie|web|webdl|web-dl|webrip|bluray|blu-ray|bdrip|hdtv|x264|x265|h264|h265|hevc|avc|aac|10bit|8bit|hdr|\d{3,4}p|4k|s\d+e\d+|v\d|\d+)$/i;
const CHINESE_LANGUAGE = /[中英简繁簡]|双语|雙語/;

function tagsOf(names) {
  const out = new Set();
  for (const name of names) {
    for (const m of String(name).matchAll(/\[([^\[\]]+)\]|【([^【】]+)】/g)) {
      const tag = (m[1] || m[2]).trim().toLowerCase();
      if (/^[0-9a-f]{8}$/.test(tag) || CHINESE_LANGUAGE.test(tag)) continue; // a checksum or a language
      if (tag.split(/[\s.&+_,]+/).filter(Boolean).every((w) => NOT_A_TAG.test(w))) continue;
      out.add(tag);
    }
  }
  return [...out];
}

function groupsOf(names) {
  const out = new Set();
  for (const name of names) {
    const bare = String(name).replace(/\.(srt|ass|ssa|vtt|zip|rar|7z|mkv|mp4)$/i, '').replace(LANG_SUFFIX, '');
    const f = features(bare);
    // Without a source or resolution, "-word" at the end is likely the title.
    if (f.group && (f.source || f.resolution)) out.add(f.group);
  }
  return [...out];
}

// Who made a candidate, as far as it shows.
export function sourceOf(c) {
  const names = [c.fileName, ...(c.releases || [])].filter(Boolean);
  return { provider: c.provider, uploader: c.uploader || null, groups: groupsOf(names), tags: tagsOf(names) };
}

const shared = (a = [], b = []) => a.find((x) => b.includes(x));
// Why two files count as from the same source, or null. The translator tag
// decides when both have one. Otherwise it takes the same site and there the
// same uploader or release group: the site alone says nothing.
export function sameSource(a, b) {
  const tag = shared(a.tags, b.tags);
  if (tag) return `translator tag [${tag}]`;
  if (a.tags?.length && b.tags?.length) return null;
  if (a.provider !== b.provider) return null;
  if (a.uploader && b.uploader) return a.uploader === b.uploader ? `${a.provider} uploader ${a.uploader}` : null;
  const group = shared(a.groups, b.groups);
  return group ? `${a.provider} release group ${group}` : null;
}

let queue = Promise.resolve();

// Called when an episode's result is saved (jobs.js). `chosen` is the Chinese
// file used. Never throws: the subtitle matters more than this note.
export function noteEpisode(video, chosen) {
  if (!isEpisode(video) || !chosen || chosen.ai) return Promise.resolve();
  queue = queue.then(async () => {
    const all = await readJson(file());
    const verdicts = await readVerdicts();
    const key = seasonKey(video);
    const record = { episode: video.episode, id: chosen.id, hash: chosen.hash ?? null, ...sourceOf(chosen), at: Date.now() };
    const old = fresh(all[key]).filter((r) => r.id !== record.id || r.episode !== record.episode);
    const reported = old.filter((r) => isReported(verdicts, video, r));
    const latest = [record, ...old.filter((r) => r.episode !== record.episode && !reported.includes(r)).sort((a, b) => b.at - a.at)];
    all[key] = [...latest.slice(0, KEEP_EPISODES), ...reported];
    for (const k of Object.keys(all)) {
      all[k] = fresh(all[k]);
      if (!all[k].length) delete all[k];
    }
    await mkdir(config.logsDir, { recursive: true });
    await writeFile(`${file()}.tmp`, JSON.stringify(all), 'utf8');
    await rename(`${file()}.tmp`, file());
  }).catch(() => {});
  return queue;
}

const timingRank = (c) => {
  const t = c.alignment?.timing;
  if (!t) return 0;
  if (t.kind === 'in-sync') return 3;
  if (t.kind === 'offset') return 2;
  return t.fixed ? 1 : 0;
};

// What must hold whatever the source: no worse a release match, the video hash
// match kept, no AI file over a human one, Simplified kept.
const noWorseFile = (c, best) =>
  (c.release?.score || 0) >= (best.release?.score || 0)
  && (!best.release?.hashMatch || Boolean(c.release?.hashMatch))
  && (!c.ai || Boolean(best.ai))
  && (best.script !== 'simplified' || c.script === 'simplified');

// The preference for one episode, from what the season's other episodes used.
// Both functions take the candidates sorted best first. Films, and seasons
// with nothing noted, get one that changes nothing.
export async function seasonPreference(video) {
  const none = { worthAligning: () => [], prefer: (list) => list };
  if (!config.sameSource || !isEpisode(video)) return none;
  await queue;
  const records = fresh((await readJson(file()))[seasonKey(video)]);
  if (!records.length) return none;
  const verdicts = await readVerdicts();
  // A source reported as wrong on two or more episodes is not preferred.
  const reported = records.filter((r) => isReported(verdicts, video, r));
  const distrusted = (s) => reported.some((r) => sameSource(r, s) && reported.some((o) => o.episode !== r.episode && sameSource(o, r)));
  // Episodes before this one first, the nearest leading. An episode with a
  // report passes nothing on.
  const distance = (r) => (r.episode < video.episode ? video.episode - r.episode : 1e6 + r.episode);
  const usable = records
    .filter((r) => r.episode !== video.episode && !reportsFor(verdicts, video, r.episode).length && !distrusted(r))
    .sort((a, b) => distance(a) - distance(b));
  if (!usable.length) return none;

  const matchOf = (c, record) => {
    const source = sourceOf(c);
    return distrusted(source) ? null : sameSource(record, source);
  };
  return {
    // Files not aligned yet that could win once they are: without timing
    // points they rank too low to have been aligned.
    worthAligning(list) {
      const best = list[0];
      if (!best) return [];
      return list
        .filter((c) => !c.aligned && noWorseFile(c, best) && c.score + WEIGHTS.timing >= best.score - MARGIN && usable.some((r) => matchOf(c, r)))
        .slice(0, EXTRA_ALIGN);
    },
    prefer(list, log = () => {}) {
      const best = list[0];
      if (!best) return list;
      const near = list.filter((c) => c === best || (
        best.score - c.score <= MARGIN
        && (c.aligned || !best.aligned)
        && timingRank(c) >= timingRank(best)
        && noWorseFile(c, best)));
      for (const record of usable) {
        const hit = near.find((c) => matchOf(c, record));
        if (!hit) continue;
        if (hit === best) return list;
        log(`\n  season preference: ${hit.id} (score ${hit.score}) over ${best.id} (${best.score}): same ${matchOf(hit, record)} as episode ${record.episode}`);
        return [hit, ...list.filter((c) => c !== hit)];
      }
      return list;
    },
  };
}
