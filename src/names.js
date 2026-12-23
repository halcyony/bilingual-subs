import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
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
  return { source: f.source, group: f.group, editions: [...new Set(f.editions)].sort().join('+') };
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
  return Boolean(c.source || (c.group && features(name).resolution) || c.editions || serviceFamilies(name).size);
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
    const rest = (all.get(key) || []).filter((e) => e.filename !== filename);
    all.set(key, [{ filename, size, at: now }, ...rest].slice(0, MAX_PER_TITLE));
    for (const [k, list] of all) if (!list.some((e) => now - e.at < MAX_AGE_MS)) all.delete(k);
    saving = saving.then(async () => {
      await mkdir(config.logsDir, { recursive: true });
      await writeFile(`${file()}.tmp`, JSON.stringify(Object.fromEntries(all)));
      await rename(`${file()}.tmp`, file());
    }).catch(() => {});
    await saving;
  } catch {}
}

// The real release name for a scrambled one, or null: not scrambled, no size
// known, no name with a fitting size, or fitting names of different releases.
export async function realNameOf(video, filename, size = null) {
  if (!isScrambled(filename)) return null;
  try {
    const list = ((await load()).get(videoKey(video)) || []).filter((e) => Date.now() - e.at < MAX_AGE_MS);
    const own = size || list.find((e) => e.filename === filename)?.size;
    if (!own) return null;
    const fits = list.filter((e) => isUseful(e.filename) && e.size >= own * SMALLEST && e.size <= own * BIGGEST);
    if (new Set(fits.map((e) => JSON.stringify(clues(e.filename)))).size !== 1) return null;
    return fits[0].filename;
  } catch {
    return null;
  }
}
