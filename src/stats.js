import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { formatSpend, spendForReport } from './translate.js';

// Counts, per app, how each subtitle list was answered: ready (the finished
// list), pending (listed while the search still runs, so the file link serves
// the "being prepared" placeholder) or empty (a remembered failure). The
// housekeeping pass logs one line per app once a day and starts a new day.
// Kept in memory and in logs/stats.json, so a restart does not lose the day.
// Only the counts are stored: no titles, no addresses.
const DAY_MS = 24 * 60 * 60 * 1000;
export const APPS = ['nuvio-android', 'nuvio-ios-or-old', 'desktop', 'stremio', 'other'];
export const OUTCOMES = ['ready', 'pending', 'empty'];

// Nuvio's phone apps: "Nuvio/1.1.1" and "okhttp/4.12.0" (Android, seen in the
// server log, v0.8-M3), and from Nuvio commit e290eab (22 Dec 2026) Android and
// iOS both send "NuvioMobile/<version>". Counted as nuvio-android, the name the
// stats already use.
export const isNuvioPhone = (ua = '') => /^(Nuvio|NuvioTV|NuvioMobile|okhttp)\//.test(ua);

// Nuvio's Android TV app, which also counts as a phone above: "Nuvio/1.1.1", and
// "NuvioTV/..." from 1.2 (read in its source). Apple devices add "CFNetwork".
export const isNuvioTv = (ua = '') => /^Nuvio(TV)?\//.test(ua) && !/CFNetwork/i.test(ua);

// User agents seen in the server log (v0.8-M3): "Nuvio/1.1.1", "okhttp/4.12.0"
// (Android), "ktor-client" (older iOS or desktop), "Mozilla/5.0 (Windows NT
// 10.0 ...)" (Nuvio desktop). Stremio's own user agent was not checked: any
// user agent naming Stremio counts as stremio, before the Windows check since
// Stremio's desktop shell also starts "Mozilla/5.0 (Windows".
export function appOf(ua = '') {
  if (isNuvioPhone(ua)) return 'nuvio-android';
  if (/ktor-client/i.test(ua)) return 'nuvio-ios-or-old';
  if (/stremio/i.test(ua)) return 'stremio';
  if (/^Mozilla\/5\.0 \(Windows/.test(ua)) return 'desktop';
  return 'other';
}

const file = () => path.join(config.logsDir, 'stats.json');
const empty = () => Object.fromEntries(APPS.map((a) => [a, Object.fromEntries(OUTCOMES.map((o) => [o, 0]))]));

let state = null;
let loading = null;
let saving = Promise.resolve();

async function load() {
  if (state) return state;
  loading ??= (async () => {
    const fresh = { since: Date.now(), counts: empty() };
    try {
      const saved = JSON.parse(await readFile(file(), 'utf8'));
      if (Number.isFinite(saved.since)) fresh.since = saved.since;
      for (const a of APPS) for (const o of OUTCOMES) {
        const n = saved.counts?.[a]?.[o];
        if (Number.isFinite(n)) fresh.counts[a][o] = n;
      }
    } catch {
      // no file yet, or unreadable: a new day starts now
    }
    state = fresh;
    return state;
  })();
  return loading;
}

// Writes one after another, through a temp file, so the file is never half written.
function save() {
  const snapshot = JSON.stringify(state);
  saving = saving.then(async () => {
    await mkdir(config.logsDir, { recursive: true });
    const tmp = `${file()}.tmp`;
    await writeFile(tmp, snapshot);
    await rename(tmp, file());
  }).catch(() => {});
  return saving;
}

export async function countAnswer(ua, outcome) {
  const s = await load();
  s.counts[appOf(ua)][outcome]++;
  save(); // the answer does not wait for the disk
}

// Resolves once every count so far is on disk.
export const flushStats = () => saving;

export async function currentStats() {
  const s = await load();
  return structuredClone(s);
}

// Called by housekeeping. Once the day is over, logs one line per app and
// starts a new day. Returns the stats lines (none if the day is not over).
export async function statsTick(log = () => {}, now = Date.now()) {
  const s = await load();
  // A date ahead of the clock was written while the clock was wrong.
  if (now - s.since < DAY_MS && now >= s.since) return [];
  const lines = APPS.map((a) => {
    const c = s.counts[a];
    return `stats 24h ${a}: ${c.ready} ready, ${c.pending} pending, ${c.empty} empty`;
  });
  for (const l of lines) log(l);
  state = { since: now, counts: empty() };
  await save();
  const spend = await spendForReport(log);
  if (spend) {
    const line = `stats month ${formatSpend(spend)}`;
    lines.push(line);
    log(line);
  }
  return lines;
}
