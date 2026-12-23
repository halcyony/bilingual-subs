import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { releaseNames } from './aiostreams.js';
import { config } from './config.js';
import { videoKey } from './episode.js';
import { features, serviceFamilies } from './release.js';

// Usenet videos often have a scrambled file name, which says nothing about the
// version, so the English file that sets the timing would be a guess. The same
// copy may have been opened under its real release name before (another app
// sends the name of the listing). Names and sizes the players sent are kept
// here per title, and a scrambled name borrows the real name of the same title
// when the sizes fit.
const MAX_PER_TITLE = 10;
const MAX_AGE_MS = 60 * 24 * 60 * 60 * 1000;
// A listing's size can include what usenet adds (5.3% seen, The Legend 1993),
// so the real name may be up to 8% bigger, but hardly smaller.
const SMALLEST = 0.995;
const BIGGEST = 1.08;

const clues = (name) => {
  const f = features(name);
  return { source: f.source, group: f.group, editions: [...new Set(f.editions)].sort().join('+'), services: [...serviceFamilies(name)].sort().join('+') };
};
// One long run of letters and digits, with nothing about the release in it.
export function isScrambled(name) {
  const stem = String(name || '').replace(/\.[a-z0-9]{2,4}$/i, '');
  return /^[a-z0-9]{12,}$/i.test(stem);
}
// Whether a file name says anything about which version it is. Without that,
// picking the file that sets the timing is a guess. A last word after a hyphen
// is a release group only next to a resolution ("Spider-Man.mkv" has none).
export function tellsVersion(name) {
  const c = clues(name);
  return Boolean(c.source || (c.group && features(name).resolution) || c.editions || c.services);
}
// Worth lending: names where the video came from.
const isUseful = (name) => Boolean(name) && !isScrambled(name) && Boolean(clues(name).source);

const file = () => path.join(config.logsDir, 'names.json');
let state = null;
let loading = null;
let saving = Promise.resolve();

async function load() {
  if (state) return state;
  loading ??= (async () => {
    const saved = await readFile(file(), 'utf8').then(JSON.parse).catch(() => null);
    state = new Map(saved && typeof saved === 'object' ? Object.entries(saved).filter(([, l]) => Array.isArray(l)) : []);
    return state;
  })();
  return loading;
}

// Remembers the name and size a player sent. Never fails.
export async function noteName(video, filename, size) {
  if (!size || !(isUseful(filename) || isScrambled(filename))) return;
  try {
    const all = await load();
    const now = Date.now();
    const key = videoKey(video);
    put(all, key, { filename, size, at: now });
    for (const [k, list] of all) if (!list.some((e) => now - e.at < MAX_AGE_MS)) all.delete(k);
    await write(all);
  } catch {}
}

// A name's entry, first in its title's list; what was known about it is kept.
function put(all, key, entry) {
  const list = all.get(key) || [];
  const old = list.find((e) => e.filename === entry.filename);
  all.set(key, [{ ...old, ...entry }, ...list.filter((e) => e !== old)].slice(0, MAX_PER_TITLE));
}
function write(all) {
  saving = saving.then(async () => {
    await mkdir(config.logsDir, { recursive: true });
    await writeFile(`${file()}.tmp`, JSON.stringify(Object.fromEntries(all)));
    await rename(`${file()}.tmp`, file());
  }).catch(() => {});
  return saving;
}

// Asks the owner's AIOStreams (src/aiostreams.js) which release a scrambled
// file is, and keeps the answer (`real`). The file name must be exactly the
// same, so it cannot pick another file. Further tries are only for no answer,
// or a list without the file yet: TRIES a day, RETRY_MS apart. Never fails.
const TRIES = 4;
const RETRY_MS = 3000;
const DAY_MS = 24 * 60 * 60 * 1000;
const asked = new Map(); // "title|file name" -> times of the tries
const asking = new Map(); // the same key -> the promise under way
export function askRealName(video, filename, log = () => {}, { retryMs = RETRY_MS } = {}) {
  if (!config.aiostreamsUrl || !isScrambled(filename)) return Promise.resolve(null);
  const key = videoKey(video);
  const id = `${key}|${filename}`;
  if (asking.has(id)) return asking.get(id);
  const job = (async () => {
    const all = await load();
    const known = (all.get(key) || []).find((e) => e.filename === filename)?.real;
    if (known) return known;
    for (let i = 0; i < 2; i++) {
      const tries = (asked.get(id) || []).filter((t) => Date.now() - t < DAY_MS);
      if (tries.length >= TRIES) return null;
      if (i) await new Promise((r) => setTimeout(r, retryMs));
      asked.set(id, [...tries, Date.now()]);
      const r = await releaseNames(video, filename);
      const good = (r.names || []).filter(isUseful);
      if (good.length && new Set(good.map((n) => JSON.stringify(clues(n)))).size === 1) {
        put(all, key, { filename, real: good[0], at: Date.now() });
        await write(all);
        log(`real name of the scrambled file, from AIOStreams: ${good[0]}`);
        return good[0];
      }
      log(`AIOStreams asked for the real name: ${r.error || (good.length ? 'it lists different releases for this file' : r.withData ? 'the file is not in its list' : 'its list has no names')}`);
      if (good.length) return null;
    }
    return null;
  })().catch(() => null).finally(() => asking.delete(id));
  asking.set(id, job);
  if (asked.size > 1000) asked.delete(asked.keys().next().value);
  return job;
}

// The real release name for a scrambled one, or null: not scrambled, no size
// known, no name with a fitting size, or fitting names of different releases.
export async function realNameOf(video, filename, size = null) {
  if (!isScrambled(filename)) return null;
  try {
    const list = ((await load()).get(videoKey(video)) || []).filter((e) => Date.now() - e.at < MAX_AGE_MS);
    const mine = list.find((e) => e.filename === filename);
    if (mine?.real) return mine.real; // from AIOStreams, for exactly this file
    const own = size || mine?.size;
    if (!own) return null;
    const fits = list.filter((e) => isUseful(e.filename) && e.size >= own * SMALLEST && e.size <= own * BIGGEST);
    if (new Set(fits.map((e) => JSON.stringify(clues(e.filename)))).size !== 1) return null;
    return fits[0].filename;
  } catch {
    return null;
  }
}
