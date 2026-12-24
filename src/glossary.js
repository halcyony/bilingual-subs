// The same names through a whole series: the forms used for people, places and
// terms in one episode's machine translation are kept for the show and given to
// the next episode's (v0.18-M2). One file per show and direction:
//
// logs/glossary/<show>.<from>-<to>.json:
//   terms: [{ "<from>": "...", "<to>": "...", episodes, last, other? }]
//   seen:  [hash of an episode's lines], so a cached episode is not counted twice
//   setAside: saved entries that are no longer used (see usableTerm), kept as they were
//
// The first form saved for a term stays, until two later episodes' notes agree
// on the same other form; `other` holds the forms one of them has given.
// Chinese to English keeps no form with Chinese in it and no one-character term.
// Delete a file to start afresh.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import * as OpenCC from 'opencc-js';
import { config } from './config.js';

const MAX_TERMS = 150;
const MAX_SENT = 60; // with the chunks
const MAX_FORM = 80; // characters; anything longer is not a name or a term
const MAX_SEEN = 500;
const MAX_OTHER = 5; // other forms remembered for one term

// The show id goes into a file name, so only plain ids are taken.
export const safeShow = (show) => (typeof show === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(show) ? show : null);

const fileFor = (show, from, to) => path.join(config.logsDir, 'glossary', `${show}.${from}-${to}.json`);

// One term however it is written: capitals, and Traditional or Simplified.
const simplified = OpenCC.Converter({ from: 'tw', to: 'cn' });
const fold = (text) => simplified(String(text)).toLowerCase().trim();

const form = (v) => {
  const t = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  return t.length <= MAX_FORM ? t : '';
};

// Whether a term may be saved or sent. A wrong form would otherwise stay for the
// whole series: in Chinese to English, a form still in Chinese, or one for a
// single character (which is said in all sorts of words).
export const usableTerm = (t, from, to) =>
  from !== 'zh' || ([...form(t?.[from])].length > 1 && !/\p{Script=Han}/u.test(form(t?.[to])));

const mostUsed = (a, b) => b.episodes - a.episodes || b.last - a.last;

// A missing file or one that isn't JSON is empty. Any other read error is
// thrown, so a file that could not be read is never written over.
async function read(file, from, to) {
  let data = null;
  try {
    data = JSON.parse(await readFile(file, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e;
  }
  const all = (Array.isArray(data?.terms) ? data.terms : []).filter((t) => form(t?.[from]) && form(t?.[to]));
  const setAside = [...(Array.isArray(data?.setAside) ? data.setAside : []), ...all.filter((t) => !usableTerm(t, from, to))];
  const terms = all
    .filter((t) => usableTerm(t, from, to))
    .map((t) => {
      const other = (Array.isArray(t.other) ? t.other : []).map(form).filter(Boolean);
      return {
        [from]: form(t[from]),
        [to]: form(t[to]),
        episodes: Number.isFinite(t.episodes) ? t.episodes : 1,
        last: Number.isFinite(t.last) ? t.last : 0,
        ...(other.length ? { other } : {}),
      };
    });
  return { terms, setAside, seen: Array.isArray(data?.seen) ? data.seen.filter((h) => typeof h === 'string') : [] };
}

// Whether a term is said in these lines. English terms must stand as words of
// their own; Chinese has no spaces between words.
function occursIn(lines, from) {
  const text = fold(lines.join('\n'));
  return (term) => {
    const t = fold(term);
    if (from !== 'en') return text.includes(t);
    const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u').test(text);
  };
}

const queues = new Map(); // file -> the write under way

/** The show's saved terms, most used first. Never throws. */
export async function loadTerms(show, from, to, log = console.log) {
  const file = fileFor(show, from, to);
  try {
    await queues.get(file);
    return (await read(file, from, to)).terms.sort(mostUsed);
  } catch (e) {
    log(`  glossary not read: ${e.message}`);
    return [];
  }
}

/**
 * The notes' glossary with the saved terms applied: `fixed` is the notes' own
 * entries with the saved form where there is one, `sent` what the chunks get
 * (the saved terms said in these lines first, then the rest of `fixed`), and
 * `other` the notes' own entries where they gave another form than the saved one.
 */
export function withSaved(glossary, saved, lines, from, to) {
  const known = new Map(saved.map((t) => [fold(t[from]), t[to]]));
  const fixed = glossary.map((g) => (known.has(fold(g?.[from])) ? { ...g, [to]: known.get(fold(g[from])) } : g));
  const other = glossary.filter((g) => known.has(fold(g?.[from])) && fold(g?.[to] ?? '') !== fold(known.get(fold(g[from]))));
  const occurs = occursIn(lines, from);
  const said = saved.filter((t) => occurs(t[from])).slice(0, MAX_SENT);
  const listed = new Set(said.map((t) => fold(t[from])));
  return { fixed, other, sent: [...said, ...fixed.filter((g) => !listed.has(fold(g?.[from])))] };
}

async function add(file, { glossary, other, lines, from, to }) {
  const data = await read(file, from, to);
  const episode = createHash('sha1').update(JSON.stringify(lines)).digest('hex');
  const first = !data.seen.includes(episode);
  const now = Date.now();
  const byTerm = new Map(data.terms.map((t) => [fold(t[from]), t]));
  const named = new Set(glossary.map((g) => fold(g?.[from])));
  const occurs = occursIn(lines, from);
  for (const [key, t] of byTerm) {
    if (!named.has(key) && !occurs(t[from])) continue;
    if (first) t.episodes++;
    t.last = now;
  }
  // Another form for a saved term, from an episode not counted before: the
  // second episode to give the same one replaces the saved form. `other` has
  // what the notes really said where `glossary` has the saved form instead.
  if (first) {
    const own = new Map([...glossary, ...other].map((g) => [fold(g?.[from]), g]));
    for (const [key, g] of own) {
      const t = byTerm.get(key);
      const target = form(g?.[to]);
      if (!t || !target || !usableTerm(g, from, to) || fold(target) === fold(t[to])) continue;
      if (t.other?.some((o) => fold(o) === fold(target))) {
        t[to] = target;
        delete t.other;
      } else t.other = [...(t.other ?? []), target].slice(-MAX_OTHER);
    }
  }
  for (const g of glossary) {
    const source = form(g?.[from]);
    const target = form(g?.[to]);
    if (!source || !target || !usableTerm(g, from, to) || byTerm.has(fold(source))) continue;
    byTerm.set(fold(source), { [from]: source, [to]: target, episodes: 1, last: now });
  }
  if (!byTerm.size) return;
  const terms = [...byTerm.values()].sort(mostUsed).slice(0, MAX_TERMS);
  const seen = [...data.seen.filter((h) => h !== episode), episode].slice(-MAX_SEEN);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(`${file}.tmp`, JSON.stringify({ terms, seen, ...(data.setAside.length ? { setAside: data.setAside } : {}) }, null, 2));
  await rename(`${file}.tmp`, file);
}

/**
 * Add an episode's terms to the show's. Writes to one file are done one after
 * another, so episodes translated at the same time lose nothing. Never throws.
 */
export function saveTerms(show, from, to, { glossary, other = [], lines, log = console.log }) {
  const file = fileFor(show, from, to);
  const done = (queues.get(file) || Promise.resolve())
    .then(() => add(file, { glossary, other, lines, from, to }))
    .catch((e) => log(`  glossary not saved: ${e.message}`));
  queues.set(file, done);
  done.then(() => {
    if (queues.get(file) === done) queues.delete(file);
  });
  return done;
}
