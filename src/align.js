import { spawnSync, spawn } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { config } from './config.js';
import { parse, toSrt } from './subtitle.js';

let alassBin; // undefined = not probed yet, null = not available

export function findAlass() {
  if (alassBin !== undefined) return alassBin;
  alassBin = null;
  for (const bin of [config.alassPath, 'alass', 'alass-cli']) {
    const r = spawnSync(bin, ['--version'], { encoding: 'utf8' });
    if (!r.error && r.status === 0) {
      alassBin = bin;
      break;
    }
  }
  return alassBin;
}

// alass normally takes a second or two. A hung process would hold a job slot
// forever, so it is killed after a minute.
const ALASS_TIMEOUT_MS = 60000;

export function runProcess(bin, args, timeoutMs = ALASS_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      p.kill();
    }, timeoutMs);
    p.stderr.on('data', (d) => (err += d));
    p.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (killed) reject(new Error(`alass timed out after ${timeoutMs / 1000}s`));
      else if (code === 0) resolve();
      else reject(new Error(`alass exited ${code}: ${err.slice(-300)}`));
    });
  });
}

async function alignAlass(bin, refCues, cues, flags = []) {
  const dir = await mkdtemp(path.join(tmpdir(), 'subalign-'));
  try {
    const ref = path.join(dir, 'ref.srt');
    const inp = path.join(dir, 'in.srt');
    const out = path.join(dir, 'out.srt');
    await writeFile(ref, toSrt(refCues));
    await writeFile(inp, toSrt(cues));
    await runProcess(bin, [ref, inp, out, ...flags]);
    return parse(await readFile(out, 'utf8'), 'out.srt');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Fallback when alass isn't available: find the single offset (and common
// framerate ratio) that maximises overlap with the reference. No split
// handling, so it can't fix mid-file drift the way alass does.
const BIN = 100; // ms
const SCALES = [1, 25 / 23.976, 23.976 / 25, 24 / 23.976, 23.976 / 24];

// Best single (scale, shift) of `cues` against the reference, by how much
// subtitle-on time overlaps.
export function bestShift(refCues, cues, { scales = [1], maxShiftMs = 120000, step = 2 } = {}) {
  const len = Math.ceil(Math.max(...refCues.map((c) => c.end), ...cues.map((c) => c.end)) * 1.1 / BIN) + 4000;
  const prefix = new Int32Array(len + 1);
  const occ = new Uint8Array(len);
  for (const c of refCues) for (let i = Math.max(0, Math.floor(c.start / BIN)); i < Math.ceil(c.end / BIN) && i < len; i++) occ[i] = 1;
  for (let i = 0; i < len; i++) prefix[i + 1] = prefix[i] + occ[i];
  const overlap = (scale, shiftBins) => {
    let sum = 0;
    for (const c of cues) {
      const a = Math.max(0, Math.min(len, Math.floor((c.start * scale) / BIN) + shiftBins));
      const b = Math.max(0, Math.min(len, Math.ceil((c.end * scale) / BIN) + shiftBins));
      sum += prefix[b] - prefix[a];
    }
    return sum;
  };
  let best = { scale: 1, shift: 0, score: -1 };
  const maxShift = Math.round(maxShiftMs / BIN);
  for (const scale of scales) {
    for (let s = -maxShift; s <= maxShift; s += step) {
      const v = overlap(scale, s);
      if (v > best.score) best = { scale, shift: s, score: v };
    }
  }
  for (let s = best.shift - step; s <= best.shift + step; s++) {
    const v = overlap(best.scale, s);
    if (v > best.score) best = { ...best, shift: s, score: v };
  }
  return { scale: best.scale, shiftMs: best.shift * BIN, overlap: best.score };
}

// Share of the cues' on-screen time that falls on reference cues (0..1).
// Subtitles for the same video score high once aligned; subtitles for a
// different title stay near the reference's own dialogue density.
export function overlapShare(refCues, cues) {
  if (!refCues.length || !cues.length) return 0;
  const len = Math.ceil(Math.max(...refCues.map((c) => c.end), ...cues.map((c) => c.end)) / BIN) + 2;
  const prefix = new Int32Array(len + 1);
  const occ = new Uint8Array(len);
  for (const c of refCues) for (let i = Math.max(0, Math.floor(c.start / BIN)); i < Math.ceil(c.end / BIN) && i < len; i++) occ[i] = 1;
  for (let i = 0; i < len; i++) prefix[i + 1] = prefix[i] + occ[i];
  let on = 0;
  let total = 0;
  for (const c of cues) {
    const a = Math.max(0, Math.min(len, Math.floor(c.start / BIN)));
    const b = Math.max(0, Math.min(len, Math.ceil(c.end / BIN)));
    on += prefix[b] - prefix[a];
    total += b - a;
  }
  return total ? on / total : 0;
}

function alignFallback(refCues, cues) {
  const { scale, shiftMs: first } = bestShift(refCues, cues, { scales: SCALES });
  // bestShift takes the first of equally good shifts, which leans early when
  // the reference's lines are longer. On mirrored times it finds the last one;
  // the middle of the two is taken (as measure.js does).
  const top = Math.ceil(Math.max(...refCues.map((c) => c.end), ...cues.map((c) => c.end * scale)) / BIN) * BIN;
  const mirror = (list, k) => list.map((c) => ({ start: top - c.end * k, end: top - c.start * k }));
  const last = -bestShift(mirror(refCues, 1), mirror(cues, scale)).shiftMs;
  const shiftMs = last >= first && last - first <= 2000 ? (first + last) / 2 : first;
  return cues.map((c) => ({ ...c, start: c.start * scale + shiftMs, end: c.end * scale + shiftMs }));
}

// How a file's timing relates to the reference:
//   'in-sync' — nothing to do
//   'offset'  — one constant delay (and/or a framerate ratio); fully fixable
//   'drift'   — different parts need different corrections (usually another cut).
//               `fixed` says whether the aligned result actually lines up.
const SYNC_MS = 300;
const DRIFT_MS = 1000;
const RESIDUAL_SEARCH_MS = 15000;
const FALLBACK_SEARCH_MS = 120000;

function linearResiduals(times, shifts) {
  const n = times.length;
  const mt = times.reduce((s, x) => s + x, 0) / n;
  const ms = shifts.reduce((s, x) => s + x, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (times[i] - mt) * (shifts[i] - ms);
    den += (times[i] - mt) ** 2;
  }
  const slope = den ? num / den : 0;
  return { slope, residuals: shifts.map((s, i) => s - (ms + slope * (times[i] - mt))) };
}

// Re-check the aligned result in chunks: each chunk's own best shift should be ~0.
function residualChunks(refCues, aligned, checkWide, chunks = 6) {
  const size = Math.ceil(aligned.length / chunks);
  const out = [];
  const silent = [];
  for (let i = 0; i < aligned.length; i += size) {
    const part = aligned.slice(i, i + size);
    if (part.length < 15) continue;
    const local = bestShift(refCues, part, { maxShiftMs: RESIDUAL_SEARCH_MS, step: 1 });
    // A large fallback transform can land on unrelated local dialogue. Check
    // for stronger evidence outside the local window before accepting it.
    const wide = checkWide ? bestShift(refCues, part, { maxShiftMs: FALLBACK_SEARCH_MS, step: 1 }) : local;
    // No overlap at any shift: nothing to compare, so no shift to report
    // (bestShift would name the first one tried, the most negative).
    const shiftMs = wide.overlap > 1.25 * local.overlap ? wide.shiftMs : local.shiftMs;
    (wide.overlap || local.overlap ? out : silent).push(shiftMs);
  }
  // A song or the credits is a piece or two. With more of the file off the
  // reference, it is probably another cut, and that counts against it.
  return silent.length * 2 <= out.length ? out : [...out, ...silent];
}

function analyseTiming(refCues, allCues, allAligned, fallback) {
  // Lines with no place in the video say nothing about how the rest fits.
  const gone = pushedOff(refCues, allAligned);
  const cues = allCues.filter((_, i) => !gone.has(i));
  const aligned = allAligned.filter((_, i) => !gone.has(i));
  const times = cues.map((c) => c.start);
  const shifts = aligned.map((c, i) => c.start - cues[i].start);
  const { slope, residuals } = linearResiduals(times, shifts);
  const nonLinearShare = residuals.filter((r) => Math.abs(r) > DRIFT_MS).length / (residuals.length || 1);
  const checkWide = fallback && shifts.some((shift) => Math.abs(shift) > RESIDUAL_SEARCH_MS);
  const chunkShifts = residualChunks(refCues, aligned, checkWide);
  const badChunks = chunkShifts.filter((s) => Math.abs(s) > DRIFT_MS).length;
  const unfixed = badChunks >= 2 || chunkShifts.some((s) => Math.abs(s) > 3 * DRIFT_MS);
  const sorted = [...shifts].sort((a, b) => a - b);
  const spread = (sorted[Math.floor(sorted.length * 0.9)] ?? 0) - (sorted[Math.floor(sorted.length * 0.1)] ?? 0);
  let kind;
  if (unfixed || nonLinearShare > 0.1) kind = 'drift';
  else if (Math.abs(sorted[Math.floor(sorted.length / 2)] ?? 0) > SYNC_MS || spread > SYNC_MS) kind = 'offset';
  else kind = 'in-sync';
  return {
    kind,
    fixed: !unfixed,
    driftShare: nonLinearShare,
    fpsRatio: 1 + slope,
    chunkShiftsMs: chunkShifts,
  };
}

// Lines that belong before the video starts (an opening or recap it doesn't
// have): alass piles them all up at 0:00. Returns the indexes of such a pile.
// It must be the start of the file, not too large, and the lines right after it
// must sit well on the reference: lines piled there by a bad alignment are not
// excused.
const MAX_PUSHED_SHARE = 0.2;
const AFTER_PILE = 40;
const AFTER_PILE_OVERLAP = 0.85;
function pushedOff(refCues, aligned) {
  let n = 0;
  while (n < aligned.length && aligned[n].start <= 0) n++;
  const real = n >= 2 && n <= MAX_PUSHED_SHARE * aligned.length
    && overlapShare(refCues, aligned.slice(n, n + AFTER_PILE)) >= AFTER_PILE_OVERLAP;
  return new Set(real ? aligned.slice(0, n).keys() : []);
}

// alass also guesses a framerate ratio, and on a file with ad breaks it can
// guess one that isn't there, then split many times to make up for it. When the
// result still drifts and doesn't sit well on the reference, it is run again
// without the guess. Taken only if nearly everything then falls on reference
// dialogue, which another title's file doesn't do.
const SURE_OVERLAP = 0.9;
const FPS_GAIN = 0.05;
async function withoutFpsGuess(bin, refCues, cues, first) {
  const before = overlapShare(refCues, first);
  if (before >= SURE_OVERLAP || analyseTiming(refCues, cues, first, false).kind !== 'drift') return first;
  try {
    const plain = await alignAlass(bin, refCues, cues, ['--disable-fps-guessing']);
    const after = overlapShare(refCues, plain);
    if (plain.length === cues.length && after >= SURE_OVERLAP && after >= before + FPS_GAIN) return plain;
  } catch {
    // the first result stands
  }
  return first;
}

// Align `cues` to `refCues`. Returns the aligned cues, how far they moved
// (medianShiftMs signed, meanAbsShiftMs) and a `timing` verdict (see above).
export async function align(refCues, cues, { useAlass = true } = {}) {
  const bin = useAlass ? findAlass() : null;
  let aligned;
  let method;
  if (bin) {
    try {
      aligned = await alignAlass(bin, refCues, cues);
      method = 'alass';
    } catch {
      // alass crashed or hung on this file: the built-in aligner still can.
      aligned = null;
    }
    if (!aligned) {
      aligned = alignFallback(refCues, cues);
      method = 'fallback(alass failed)';
    } else if (aligned.length !== cues.length) {
      // alass shouldn't drop cues; if it did, our shift stats would be wrong.
      aligned = alignFallback(refCues, cues);
      method = 'fallback(alass cue mismatch)';
    } else aligned = await withoutFpsGuess(bin, refCues, cues, aligned);
  } else {
    aligned = alignFallback(refCues, cues);
    method = 'fallback';
  }
  const gone = method === 'alass' ? pushedOff(refCues, aligned) : new Set();
  const timing = analyseTiming(refCues, cues, aligned, method !== 'alass');
  const shifts = aligned.map((c, i) => c.start - cues[i].start).filter((_, i) => !gone.has(i)).sort((a, b) => a - b);
  const medianShiftMs = shifts.length ? shifts[Math.floor(shifts.length / 2)] : 0;
  const meanAbsShiftMs = shifts.reduce((s, x) => s + Math.abs(x), 0) / (shifts.length || 1);
  return { cues: aligned.filter((_, i) => !gone.has(i)), method, medianShiftMs, meanAbsShiftMs, timing };
}
