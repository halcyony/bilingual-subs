// How well `align` handles the usual timing faults: makes pairs of cue lists
// (a reference and a damaged second-language list of the same dialogue), aligns
// them with alass and with the built-in aligner, and prints a table.
//
//   ALASS_PATH=/path/to/alass node bin/timing-report.js [--seeds 20] [--tracks dir]
//       [--only case,case] [--mode alass|builtin] [--jobs 2] [--json out.json]
//
// --tracks: a folder of saved track files (*.json.gz) whose cue TIMES are the
// reference lists; their text is never read into a case. Without it the times
// are made up with the same densities. test/timing.js uses the makers here.
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { align, findAlass } from '../src/align.js';

export function rng(seed) {
  let a = (seed * 2654435761) >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.between = (lo, hi) => lo + next() * (hi - lo);
  next.int = (lo, hi) => Math.floor(next.between(lo, hi + 1));
  next.sign = () => (next() < 0.5 ? -1 : 1);
  return next;
}

const cue = (start, end) => ({ start: Math.round(start), end: Math.round(end), text: 'line' });

// Cue durations and gaps as measured on 1,839 real episodes: about 2 s a line,
// 0.3 s between lines, 1 in 10 pauses over 2.6 s, 1 in 100 over 19 s.
function syntheticRef(r, lengthMs) {
  const out = [];
  let t = r.between(5000, 100000);
  while (t < lengthMs) {
    const dur = r.between(900, 3300);
    out.push(cue(t, t + dur));
    const p = r();
    t += dur + (p < 0.55 ? r.between(40, 450) : p < 0.9 ? r.between(450, 2600) : p < 0.99 ? r.between(2600, 19000) : r.between(19000, 45000));
  }
  return out;
}

// Real episodes as [[startMs, endMs], ..] per show.
export function loadTracks(dir) {
  const shows = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.json.gz')).sort()) {
    const eps = Object.values(JSON.parse(gunzipSync(readFileSync(path.join(dir, f)))).episodes)
      .map((e) => (e.cues || []).map((c) => [c[0], c[0] + c[1]]).sort((a, b) => a[0] - b[0]))
      .filter((c) => c.length >= 300);
    if (eps.length) shows.push(eps);
  }
  return shows;
}

// The reference list for one seed: an episode, or (every 4th seed) a film made
// of two episodes. `show` picks which show it comes from.
function reference(r, seed, shows, show) {
  const film = seed % 4 === 3;
  if (!shows) return syntheticRef(r, film ? 6000000 : 2650000);
  const eps = shows[show ?? r.int(0, shows.length - 1)];
  const one = () => eps[r.int(0, eps.length - 1)].map(([s, e]) => cue(s, e));
  const first = one();
  if (!film) return first;
  const from = first[first.length - 1].end + 8000;
  return [...first, ...one().map((c) => cue(c.start + from, c.end + from))];
}

// The same dialogue as a second file would cut it: lines merged and split,
// 5 to 15% missing, every time off by up to 300 ms.
export function otherFile(r, ref) {
  const lines = [];
  for (let i = 0; i < ref.length; i++) {
    const a = ref[i];
    const b = ref[i + 1];
    const p = r();
    if (p < 0.15 && b && b.start - a.end < 1500 && b.end - a.start < 7000) {
      lines.push(cue(a.start, b.end));
      i++;
    } else if (p > 0.85 && a.end - a.start > 2000) {
      const mid = a.start + (a.end - a.start) * r.between(0.35, 0.65);
      lines.push(cue(a.start, mid - 40), cue(mid + 40, a.end));
    } else lines.push({ ...a });
  }
  const missing = r.between(0.05, 0.15);
  return lines.filter(() => r() >= missing).map((c) => {
    const start = Math.max(0, c.start + r.between(-300, 300));
    return cue(start, Math.max(start + 400, c.end + r.between(-300, 300)));
  });
}

const move = (c, ms) => cue(c.start + ms, c.end + ms);
const endOf = (list) => list[list.length - 1].end;

// A pair: `ref` (in step with the video) and `file` (damaged), with `truth[i]`
// the right start of file[i], or null for a line the video doesn't have.
function pair(ref, lines, damage = (t) => t) {
  const kept = lines.map((c) => ({ truth: c.truth === undefined ? c.start : c.truth, c, at: damage(c.start) }))
    .filter((x) => x.at >= 0);
  return {
    ref,
    // Each line has its own text, to find it again in the result.
    // A line that straddles a break keeps its own length.
    file: kept.map((x, i) => ({ ...cue(x.at, x.at + Math.min(damage(x.c.end) - x.at, (x.c.end - x.c.start) * 1.1)), text: `line ${i}` })),
    truth: kept.map((x) => x.truth),
  };
}

const shifted = (lo, hi, sign) => (r, ref) => {
  const ms = r.between(lo, hi) * 1000 * (sign || r.sign());
  return pair(ref, otherFile(r, ref), (t) => t + ms);
};

const scaled = (ratio) => (r, ref) => {
  const ms = r.between(-5000, 5000);
  return pair(ref, otherFile(r, ref), (t) => t * ratio + ms);
};

// Break points spread over the middle of the file, at the pause nearest each.
function breaks(r, ref, n) {
  const span = endOf(ref) - ref[0].start;
  return Array.from({ length: n }, (_, k) => {
    const want = ref[0].start + span * ((k + r.between(0.6, 1.4)) / (n + 1));
    const i = ref.findIndex((c) => c.start >= want);
    return ref[Math.max(1, i)].start - 20;
  }).sort((a, b) => a - b);
}

const addedBefore = (points, lengths, t) => points.reduce((s, p, k) => s + (t >= p ? lengths[k] : 0), 0);

// Ad breaks the file has and the video doesn't (in), or the reverse (cut).
const adBreaks = (kind, count) => (r, ref) => {
  const n = count ?? r.int(2, 6);
  const points = breaks(r, ref, n);
  const lengths = points.map(() => r.between(30, 240) * 1000);
  const lines = otherFile(r, ref);
  if (kind === 'in') return pair(ref, lines, (t) => t + addedBefore(points, lengths, t));
  const widen = (c) => move(c, addedBefore(points, lengths, c.start));
  return pair(ref.map(widen), lines.map((c) => ({ ...c, truth: widen(c).start })));
};

function scene(r, ref) {
  const length = r.between(60, Math.min(480, endOf(ref) / 4000)) * 1000;
  const from = r.between(endOf(ref) * 0.15, endOf(ref) * 0.85 - length);
  return { from, to: from + length, length, has: (c) => c.start >= from && c.start < from + length };
}

// The file leaves a scene's lines out; its timing is the video's (plus `extra`).
const sceneUntranslated = (extra = 0) => (r, ref) => {
  const s = scene(r, ref);
  return pair(ref, otherFile(r, ref).filter((c) => !s.has(c)), (t) => t + extra);
};

// The file comes from a video without the scene: later lines are early.
const sceneCutFromFile = (r, ref) => {
  const s = scene(r, ref);
  return pair(ref, otherFile(r, ref).filter((c) => !s.has(c)), (t) => (t >= s.to ? t - s.length : t));
};

// The video (and reference) lack a scene the file has.
const sceneCutFromRef = (r, ref) => {
  const s = scene(r, ref);
  const back = (t) => (t >= s.to ? t - s.length : t);
  const lines = otherFile(r, ref).map((c) => ({ ...c, truth: s.has(c) ? null : back(c.start) }));
  return pair(ref.filter((c) => !s.has(c)).map((c) => cue(back(c.start), back(c.end))), lines);
};

// A recap or credits at the start that only one side has, or two that differ.
const opening = (mode) => (r, ref) => {
  const len = () => r.between(30, 120) * 1000;
  const a = mode === 'file' ? 0 : len();
  const b = mode === 'video' ? 0 : len();
  const body = ref.map((c) => move(c, -ref[0].start + 2000));
  const introOf = (ms) => {
    const out = [];
    for (let t = 1000; t < ms - 3500;) {
      const dur = r.between(900, 3000);
      out.push(cue(t, t + dur));
      t += dur + r.between(60, 900);
    }
    return out;
  };
  const lines = otherFile(r, body).map((c) => ({ ...move(c, b), truth: c.start + a }));
  return pair(
    [...introOf(a), ...body.map((c) => move(c, a))],
    [...introOf(b).map((c) => ({ ...c, truth: null })), ...lines],
  );
};

const half = (which, rebase) => (r, ref) => {
  const middle = endOf(ref) / 2;
  const lines = otherFile(r, ref).filter((c) => (which === 1 ? c.start < middle : c.start >= middle));
  const ms = rebase ? -(lines[0].start - r.between(2000, 30000)) : r.between(-8000, 8000);
  return pair(ref, lines, (t) => t + ms);
};

// Few lines: long wordless stretches, about a quarter of the usual dialogue.
const sparse = (r, ref) => {
  let keep = false;
  const thin = ref.filter((c, i) => {
    if (i % 8 === 0) keep = r() < 0.25;
    return keep;
  });
  const ms = r.between(3, 40) * 1000 * r.sign();
  return pair(thin, otherFile(r, thin), (t) => t + ms);
};

export const CASES = {
  'in step': (r, ref) => pair(ref, otherFile(r, ref)),
  'shift 0.5-10 s': shifted(0.5, 10),
  'shift 10-90 s': shifted(10, 90),
  '25 fps file on 23.976': scaled(23.976 / 25),
  '23.976 file on 25': scaled(25 / 23.976),
  '24 fps file on 23.976': scaled(23.976 / 24),
  '23.976 file on 24': scaled(24 / 23.976),
  'slow drift 1-6 s': (r, ref) => {
    const total = r.between(1000, 6000) * r.sign();
    const end = endOf(ref);
    return pair(ref, otherFile(r, ref), (t) => t + total * (t / end) + 6500);
  },
  '1 ad break in file': adBreaks('in', 1),
  '2-6 ad breaks in file': adBreaks('in'),
  '1 ad break cut from file': adBreaks('cut', 1),
  '2-6 ad breaks cut from file': adBreaks('cut'),
  'scene untranslated': sceneUntranslated(),
  'scene untranslated, 5 s late': sceneUntranslated(5000),
  'scene cut from file': sceneCutFromFile,
  'scene cut from video': sceneCutFromRef,
  'extra opening in file': opening('file'),
  'opening only in video': opening('video'),
  'different openings': opening('both'),
  'first half only': half(1),
  'second half only': half(2),
  'second half from 0': half(2, true),
  'sparse dialogue': sparse,
};

export function makeCase(name, seed, shows) {
  const r = rng(seed + 1);
  return CASES[name](r, reference(r, seed, shows));
}

// Two files that don't belong together: different shows, or (sameShow) two
// episodes of one.
export function makeUnrelated(seed, shows, sameShow = false) {
  const r = rng(seed + 5000);
  const n = shows?.length;
  const a = n ? r.int(0, n - 1) : 0;
  const b = n ? (sameShow ? a : (a + r.int(1, n - 1)) % n) : 0;
  return { ref: reference(r, seed, shows, a), file: otherFile(r, reference(r, seed, shows, b)) };
}

// What the pipeline does with a file: it is dropped only for uncorrectable drift.
export const accepted = (t) => !(t.kind === 'drift' && !t.fixed);

export function measure(result, truth) {
  let n = 0;
  let near = 0;
  let close = 0;
  const at = new Map(result.cues.map((c) => [c.text, c.start]));
  truth.forEach((t, i) => {
    if (t === null) return;
    n++;
    const off = Math.abs((at.get(`line ${i}`) ?? Infinity) - t);
    if (off <= 300) near++;
    if (off <= 1000) close++;
  });
  return { within03: near / n, within1: close / n };
}

async function inTurns(items, jobs, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: jobs }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }));
  return out;
}

const mean = (rows, key) => rows.reduce((s, x) => s + x[key], 0) / rows.length;

async function main() {
  const arg = (name, fallback) => {
    const i = process.argv.indexOf(`--${name}`);
    return i < 0 ? fallback : process.argv[i + 1];
  };
  const seeds = Number(arg('seeds', 20));
  const jobs = Number(arg('jobs', 2));
  const dir = arg('tracks', '/tmp/trk/tracks');
  const shows = existsSync(dir) ? loadTracks(dir) : null;
  const only = arg('only')?.split(',');
  const modes = arg('mode') ? [arg('mode')] : ['alass', 'builtin'];
  if (modes.includes('alass') && !findAlass()) throw new Error('alass not found: set ALASS_PATH');
  console.log(shows ? `reference times: ${shows.length} shows from ${dir}` : 'reference times: made up');
  const results = [];
  const run = async (ref, file, mode) => {
    const started = Date.now();
    const r = await align(ref, file, { useAlass: mode === 'alass' });
    return { r, seconds: (Date.now() - started) / 1000 };
  };
  const all = Array.from({ length: seeds }, (_, i) => i);
  console.log('\n| case | mode | within 0.3 s | within 1 s | seeds under 90% at 1 s | verdicts (in-sync/offset/drift fixed/drift not fixed) | s |');
  console.log('|---|---|---|---|---|---|---|');
  const verdicts = (rows) => ['in-sync', 'offset', 'fixed', 'unfixed'].map((v) => rows.filter((x) => x.verdict === v).length).join('/');
  const verdict = (t) => (t.kind === 'drift' ? (t.fixed ? 'fixed' : 'unfixed') : t.kind);
  for (const name of Object.keys(CASES).filter((c) => !only || only.includes(c))) {
    for (const mode of modes) {
      const rows = await inTurns(all, jobs, async (seed) => {
        const c = makeCase(name, seed, shows);
        const { r, seconds } = await run(c.ref, c.file, mode);
        return { seed, ...measure(r, c.truth), verdict: verdict(r.timing), seconds };
      });
      results.push({ name, mode, rows });
      console.log(`| ${name} | ${mode} | ${(100 * mean(rows, 'within03')).toFixed(0)}% | ${(100 * mean(rows, 'within1')).toFixed(0)}% | ${rows.filter((x) => x.within1 < 0.9).length} | ${verdicts(rows)} | ${mean(rows, 'seconds').toFixed(2)} |`);
    }
  }
  if (!only || only.includes('unrelated')) {
    console.log('\n| pair | mode | accepted | kind not drift | s |');
    console.log('|---|---|---|---|---|');
    const pairs = Array.from({ length: seeds * 5 }, (_, i) => i);
    for (const sameShow of [false, true]) {
      if (sameShow && !shows) continue;
      const name = sameShow ? 'another episode of the show' : 'unrelated films';
      for (const mode of modes) {
        const rows = await inTurns(pairs, jobs, async (seed) => {
          const c = makeUnrelated(seed, shows, sameShow);
          const { r, seconds } = await run(c.ref, c.file, mode);
          return { seed, accepted: accepted(r.timing), steady: r.timing.kind !== 'drift', seconds };
        });
        results.push({ name, mode, rows });
        console.log(`| ${name} | ${mode} | ${rows.filter((x) => x.accepted).length} of ${rows.length} | ${rows.filter((x) => x.steady).length} | ${mean(rows, 'seconds').toFixed(2)} |`);
      }
    }
  }
  if (arg('json')) writeFileSync(arg('json'), JSON.stringify(results));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
