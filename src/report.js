import { readdirSync } from 'node:fs';
import { appendFile, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { videoLabel } from './episode.js';
import { isSoundOnly } from './merge.js';
import { formatSpend, spendForReport } from './translate.js';

// Weekly problem report (v0.9-M12). Every finished job adds one line to
// logs/jobs.jsonl: what was played, how it ended, which subtitles were used
// and any warning signs. Once a week the housekeeping pass writes
// logs/report-<YYYY-MM-DD>.md (and .json) listing the titles that did not end
// as a clean merged or bilingual result, or that show a warning sign, and how
// often each subtitle source failed.
// Records are kept 8 weeks. No addresses or tokens are stored.
const DAY_MS = 24 * 60 * 60 * 1000;
export const WEEK_MS = 7 * DAY_MS;
export const KEEP_MS = 8 * WEEK_MS;
const CLEAN = new Set(['merged', 'bilingual']);
export const OUTCOMES = ['merged', 'bilingual', 'translated', 'chinese-only', 'nothing', 'title-mismatch', 'failed'];

const recordsFile = () => path.join(config.logsDir, 'jobs.jsonl');
const stateFile = () => path.join(config.logsDir, 'report-state.json');
const localDate = (ms) => new Date(ms).toLocaleString('sv-SE').slice(0, 10);

// Each file in providers/ is one source, named like its file.
const PROVIDER_NAMES = new Set(readdirSync(new URL('./providers/', import.meta.url))
  .filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -3)));

// Failures per source from the pipeline's `trouble` strings ("<name> search: ..",
// "<name>:<id> download: ..", "<name> season search: .."). Only counts are kept,
// never the error text. Returns null when no source failed.
function countFailures(trouble = []) {
  const n = {};
  for (const t of trouble) {
    const name = /^(\w+)(?: search:| season search:|:.*? download:)/.exec(t)?.[1];
    if (PROVIDER_NAMES.has(name)) n[name] = (n[name] || 0) + 1;
  }
  return Object.keys(n).length ? n : null;
}

// Reads the pipeline's log lines as they go by (jobs.js passes each one here)
// for what the result alone does not say: the title's name, and whether the
// file name's episode title was not found in the season (the pipeline then
// gives up with the same error as "no subtitles exist").
export function watchLine(seen, line) {
  const t = /^(?:Episode|Movie): (.*?) \(/.exec(line);
  if (t && !seen.title && t[1] !== '?') seen.title = t[1];
  if (/^episode title ".*" not found in season/.test(line)) seen.titleMismatch = true;
}

const HAS_CHINESE = /[\u3400-\u9fff\uf900-\ufaff]/;

// Cues of a finished SRT that carry no Chinese, and the longest run of them.
// Cues that are only a sound description are left out of all three figures.
export function emptyChinese(srt = '') {
  const cues = srt.split(/\r?\n\s*\r?\n/).map((b) => b.trim()).filter(Boolean)
    .map((b) => b.split(/\r?\n/).filter((l) => !/^\d+$/.test(l.trim()) && !l.includes('-->')).join('\n'))
    .filter((t) => HAS_CHINESE.test(t) || !isSoundOnly(t));
  let empty = 0;
  let run = 0;
  let longest = 0;
  for (const text of cues) {
    if (HAS_CHINESE.test(text)) {
      run = 0;
      continue;
    }
    empty++;
    longest = Math.max(longest, ++run);
  }
  return { cues: cues.length, empty, longestRun: longest };
}

const ASKED = 'viewer asked for another subtitle';

// One record from a finished job: { result } or { error }, plus what
// watchLine saw. `another`: the result is the second best one a viewer asked
// for, and this is the id of the first.
export function jobRecord(video, filename, { result, error, seen = {}, another = null }, now = Date.now()) {
  const rec = {
    at: now,
    id: videoLabel(video),
    imdbId: video.imdbId,
    season: video.season ?? null,
    episode: video.episode ?? null,
    file: filename || null,
    title: seen.title || null,
    outcome: null,
    zh: null,
    en: null,
    engine: null,
    warnings: [],
  };
  const failures = countFailures((error || result).trouble);
  if (failures) rec.sourceFailures = failures;
  if (error) {
    if (error.code === 'NO_SUBTITLES') rec.outcome = seen.titleMismatch ? 'title-mismatch' : 'nothing';
    else rec.outcome = `failed: ${String(error.message || error).slice(0, 200)}`;
    if (error.code === 'NO_SUBTITLES' && error.transient) rec.warnings.push('some searches or downloads failed');
    return rec;
  }
  if (another) {
    rec.another = true;
    rec.warnings.push(`${ASKED} (the first was ${another})`);
  }
  rec.outcome = result.mode;
  rec.en = result.reference?.id || null;
  if (result.mode === 'translated') {
    rec.engine = /machine-translated by (.+)/.exec(result.chosen?.ai || '')?.[1] || null;
  } else {
    rec.zh = result.chosen?.id || null;
  }
  const e = emptyChinese(result.srt);
  if (e.cues && (e.empty / e.cues > 0.01 || e.longestRun >= 2)) {
    rec.warnings.push(`${e.empty} of ${e.cues} cues without Chinese (longest run ${e.longestRun})`);
  }
  if (result.altShiftMs != null) rec.warnings.push(`alt timing used (${(result.altShiftMs / 1000).toFixed(1)}s)`);
  if (filename && result.reference && !(result.reference.release?.score > 0)) {
    rec.warnings.push('English reference has no release match');
  }
  return rec;
}

// Appends one record. Never throws: the report must not break a job.
export async function recordJob(video, filename, outcome, now = Date.now()) {
  try {
    const rec = jobRecord(video, filename, outcome, now);
    await mkdir(config.logsDir, { recursive: true });
    await appendFile(recordsFile(), `${JSON.stringify(rec)}\n`);
    return rec;
  } catch {
    return null;
  }
}

export async function readRecords() {
  let text = '';
  try {
    text = await readFile(recordsFile(), 'utf8');
  } catch {
    return [];
  }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // a half-written line: skip it
    }
  }
  return out;
}

// Drops records older than 8 weeks. Returns how many were dropped.
export async function pruneRecords(now = Date.now()) {
  const all = await readRecords();
  const keep = all.filter((r) => Number.isFinite(r.at) && now - r.at <= KEEP_MS);
  if (keep.length === all.length) return 0;
  const tmp = `${recordsFile()}.tmp`;
  await writeFile(tmp, keep.map((r) => `${JSON.stringify(r)}\n`).join(''));
  await rename(tmp, recordsFile());
  return all.length - keep.length;
}

const outcomeKind = (o) => (String(o).startsWith('failed') ? 'failed' : o);
const isProblem = (r) => !CLEAN.has(r.outcome) || r.warnings?.length > 0;

// Source failures over every job of the week, most first. Null when none.
function sumFailures(records) {
  const sources = new Map();
  for (const r of records) {
    for (const [source, n] of Object.entries(r.sourceFailures || {})) {
      const s = sources.get(source) || { source, failures: 0, jobs: 0 };
      s.failures += n;
      s.jobs++;
      sources.set(source, s);
    }
  }
  if (!sources.size) return null;
  return { jobs: records.length, sources: [...sources.values()].sort((a, b) => b.failures - a.failures || a.source.localeCompare(b.source)) };
}

// The report for records in [from, to): the latest record per title and file,
// problem titles grouped by show, and a count per outcome.
export function buildReport(records, { from, to, spend }) {
  const latest = new Map();
  const week = records.filter((r) => r.at >= from && r.at < to);
  const asked = new Map();
  for (const r of week) {
    const key = `${r.id}|${r.file || ''}`;
    if (r.another) asked.set(key, [...(asked.get(key) || []), r]);
    else if (!latest.has(key) || latest.get(key).at <= r.at) latest.set(key, r);
  }
  // A viewer's complaint stays listed whatever was built afterwards.
  for (const [key, list] of asked) {
    const base = latest.get(key) || list.at(-1);
    const complaints = list.flatMap((r) => r.warnings.filter((w) => w.startsWith(ASKED)));
    latest.set(key, { ...base, warnings: [...new Set([...(base.warnings || []).filter((w) => !w.startsWith(ASKED)), ...complaints])] });
  }
  const counts = Object.fromEntries(OUTCOMES.map((o) => [o, 0]));
  const shows = new Map();
  for (const r of latest.values()) {
    const kind = outcomeKind(r.outcome);
    counts[kind] = (counts[kind] || 0) + 1;
    if (!isProblem(r)) continue;
    const show = r.title ? `${r.title} (${r.imdbId})` : r.imdbId;
    if (!shows.has(show)) shows.set(show, []);
    const reasons = [CLEAN.has(r.outcome) ? null : r.outcome, ...(r.warnings || [])].filter(Boolean);
    const used = [r.zh && `zh ${r.zh}`, r.en && `en ${r.en}`, r.engine && `engine ${r.engine}`].filter(Boolean);
    shows.get(show).push({
      at: r.at,
      id: r.id,
      file: r.file,
      outcome: r.outcome,
      reasons,
      used,
    });
  }
  const problems = [...shows.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([show, items]) => ({ show, items: items.sort((a, b) => a.id.localeCompare(b.id)) }));
  const sourceFailures = sumFailures(week);
  return { from, to, titles: latest.size, problems, counts, ...(sourceFailures && { sourceFailures }), ...(spend && { spend }) };
}

export function formatReport(rep) {
  const lines = [`# Problem report ${localDate(rep.from)} to ${localDate(rep.to)}`, ''];
  const n = rep.problems.reduce((s, p) => s + p.items.length, 0);
  lines.push(`${rep.titles} title(s) built, ${n} with a problem.`, '');
  if (rep.spend) lines.push(`Month ${formatSpend(rep.spend)}`, '');
  for (const p of rep.problems) {
    lines.push(`## ${p.show}`);
    for (const i of p.items) {
      const what = [i.id, i.file].filter(Boolean).join(' ');
      lines.push(`- ${what}: ${i.reasons.join('; ')}${i.used.length ? ` [${i.used.join(', ')}]` : ''}`);
    }
    lines.push('');
  }
  if (rep.sourceFailures) {
    lines.push('## Source failures', `${rep.sourceFailures.jobs} job(s) this week.`);
    for (const s of rep.sourceFailures.sources) lines.push(`- ${s.source}: ${s.failures} failure(s) in ${s.jobs} job(s)`);
    lines.push('');
  }
  lines.push('## Summary');
  for (const [o, c] of Object.entries(rep.counts)) lines.push(`- ${o}: ${c}`);
  return `${lines.join('\n')}\n`;
}

export async function reportFor(from, to, log = console.error) {
  const records = await readRecords();
  const spend = await spendForReport(log);
  return buildReport(records, { from, to, spend });
}

// Called by housekeeping. Once 7 days have passed since the last report (or
// since the first tick), writes the week's report and logs one line pointing
// at it. Returns the file written, or null.
export async function reportTick(log = () => {}, now = Date.now()) {
  let since = null;
  try {
    since = JSON.parse(await readFile(stateFile(), 'utf8')).since;
  } catch {
    // no report yet
  }
  await mkdir(config.logsDir, { recursive: true });
  const saveState = async (ms) => {
    await writeFile(`${stateFile()}.tmp`, JSON.stringify({ since: ms }));
    await rename(`${stateFile()}.tmp`, stateFile());
  };
  if (!Number.isFinite(since)) {
    await saveState(now);
    return null;
  }
  if (now - since < WEEK_MS) return null;
  const rep = await reportFor(now - WEEK_MS, now + 1, log);
  const name = `report-${localDate(now)}`;
  await writeFile(path.join(config.logsDir, `${name}.md`), formatReport(rep));
  await writeFile(path.join(config.logsDir, `${name}.json`), JSON.stringify(rep, null, 2));
  await saveState(now);
  const n = rep.problems.reduce((s, p) => s + p.items.length, 0);
  log(`report: weekly problem report written to logs/${name}.md (${n} problem title(s) of ${rep.titles})`);
  return path.join(config.logsDir, `${name}.md`);
}

// The newest report written by reportTick: { md, json } or null.
export async function latestReport() {
  let names = [];
  try {
    names = await readdir(config.logsDir);
  } catch {
    return null;
  }
  const newest = names.filter((n) => /^report-\d{4}-\d{2}-\d{2}\.md$/.test(n)).sort().pop();
  if (!newest) return null;
  const base = path.join(config.logsDir, newest.slice(0, -3));
  const md = await readFile(`${base}.md`, 'utf8');
  let json = null;
  try {
    json = await readFile(`${base}.json`, 'utf8');
  } catch {
    // .md only (written by hand): the route says so
  }
  return { md, json };
}
