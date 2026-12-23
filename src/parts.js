// Two files that are each only part of the film (CD1 and CD2, two halves, one
// skipping whole scenes) make one. Where the chosen Chinese file says nothing
// for a whole stretch, another human file may fill it. fill.js can't: it wants
// shared lines around every line it takes. A wrong film's lines must never get
// in, so a part needs a constant timing against the English and one more piece
// of evidence. Measurements in NOTES.md.
import { align } from './align.js';
import { toSimplified } from './detect.js';
import { config } from './config.js';
import { comparePairs, place, zhOnly } from './fill.js';
import { isSoundOnly } from './merge.js';

const HAN = /\p{Script=Han}/u;
// A missing stretch: the chosen file is silent this long, over this many
// English lines. Shorter gaps are fill.js's job.
const HOLE_MS = 60000;
const HOLE_LINES = 10;
const MIN_PART_CUES = 100;
const MAX_FILES = 8;
// The files share lines: from this many on they must not disagree.
const MIN_SHARED = 5;
const ALIKE = 1 / 3;
// Around the edges of a stretch.
const SEAM_MS = 5 * 60000;
const SEAM_PAIRS = 8;
const SEAM_SHARE = 0.5;
// Share of lines starting together with an English line, over the whole part
// and in every block of BLOCK lines.
const ONSET_MS = 700;
const BLOCK = 40;
const FITS = { all: 0.6, block: 0.4 };
// With no other evidence. A wrong film reached 0.79 at its best shift.
const FITS_ALONE = { all: 0.85, block: 0.7 };

export function onsetFit(refCues, cues) {
  const starts = refCues.map((c) => c.start).sort((a, b) => a - b);
  let j = 0;
  const hits = [...cues].sort((a, b) => a.start - b.start).map((c) => {
    while (j < starts.length - 1 && starts[j + 1] <= c.start) j++;
    return Math.min(Math.abs(starts[j] - c.start), Math.abs((starts[j + 1] ?? Infinity) - c.start)) <= ONSET_MS ? 1 : 0;
  });
  const share = (list) => list.reduce((s, x) => s + x, 0) / (list.length || 1);
  let block = share(hits);
  for (let i = 0; i + BLOCK / 2 <= hits.length; i += BLOCK) block = Math.min(block, share(hits.slice(i, i + BLOCK)));
  return { all: share(hits), block };
}
const fits = (fit, min) => fit.all >= min.all && fit.block >= min.block;

// "Film.CD2.srt" -> { rest: "film", part: 2 }. Null without a marker.
// TODO: Chinese part markers are not recognised: no checked source for them.
const MARKER = /(?<![a-z0-9])(?:cd|dis[ck]|part|pt)[ ._-]?([1-4])(?![a-z0-9])/i;
export function partMarker(name) {
  const bare = String(name || '').replace(/^.*[\\/]/, '').replace(/\.(srt|ass|ssa|vtt)$/i, '');
  const m = bare.match(MARKER);
  return m ? { part: Number(m[1]), rest: bare.replace(MARKER, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '') } : null;
}
const sameRelease = (a, b) => {
  const x = partMarker(a.fileName);
  const y = partMarker(b.fileName);
  return Boolean(x && y && x.rest && x.rest === y.rest && x.part !== y.part);
};

// Stretches without a line of `main` that hold many English lines:
// [{ start, end }].
export function findHoles(cues, main) {
  const holes = [];
  let at = 0;
  const lines = [...main].sort((a, b) => a.start - b.start);
  for (const m of [...lines, { start: Infinity, end: Infinity }]) {
    const hole = { start: at, end: m.start };
    if (hole.end - hole.start >= HOLE_MS) {
      const inside = cues.filter((c) => c.start >= hole.start && c.end <= hole.end && !HAN.test(c.text) && !isSoundOnly(c.text));
      if (inside.length >= HOLE_LINES) holes.push(hole);
    }
    at = Math.max(at, m.end);
  }
  return holes;
}

// What shows that `c` belongs to the same film around one hole, or null.
// `timing`: its fit against the English, already good enough with other evidence.
function evidenceFor(hole, { c, best, pairs, fit }) {
  const sides = [
    pairs.filter((p) => p.at <= hole.start && p.at >= hole.start - SEAM_MS),
    pairs.filter((p) => p.at >= hole.end && p.at <= hole.end + SEAM_MS),
  ];
  const share = (list) => list.filter((p) => p.alike >= ALIKE).length / list.length;
  if (sides.some((s) => s.length >= 3 && share(s) < SEAM_SHARE)) return null;
  const near = sides.flat();
  if (near.length >= SEAM_PAIRS && share(near) >= SEAM_SHARE) return 'agrees where the two meet';
  if (sameRelease(best, c)) return 'another part of the same release';
  if (c.byId && best.byId && fits(fit, FITS_ALONE)) return 'listed for this title, timing fits the English closely';
  return null;
}

// `out`: the merged cues. `best`: the chosen Chinese file, `others`: the rest
// still in the running. Returns { cues, main }: the output with the missing
// stretches filled, and the Chinese cues now behind it. Lines that have Chinese
// never change.
export async function addParts({ out, best, others, refCues, log }) {
  let cues = out;
  let main = best.alignment?.cues || best.cues;
  if (best.alignment?.timing.kind === 'drift') return { cues, main };
  const usable = others
    .filter((c) => !c.ai && c.hash !== best.hash && !c.flags?.foreignPartsOnly && (config.toSimplified || c.script === best.script))
    .sort((a, b) => sameRelease(best, b) - sameRelease(best, a))
    .slice(0, MAX_FILES);
  for (const c of usable) {
    const holes = findHoles(cues, zhOnly(main));
    if (!holes.length) break;
    try {
      const { cues: aligned, timing } = c.alignment || (await align(refCues, c.cues));
      if (timing.kind === 'drift') continue;
      let theirs = zhOnly(aligned).sort((a, b) => a.start - b.start);
      if (theirs.length < MIN_PART_CUES) continue;
      const fit = onsetFit(refCues, theirs);
      if (!fits(fit, FITS)) continue;
      if (config.toSimplified && c.script === 'traditional') theirs = theirs.map((q) => ({ ...q, text: toSimplified(q.text) }));
      const pairs = comparePairs(zhOnly(main), theirs);
      if (pairs.length >= MIN_SHARED && pairs.filter((p) => p.alike >= ALIKE).length < 0.3 * pairs.length) continue;
      const proven = holes.map((h) => ({ ...h, why: evidenceFor(h, { c, best, pairs, fit }) })).filter((h) => h.why);
      const r = place(cues, theirs, (z, cue) => proven.some((h) => cue.start >= h.start && cue.end <= h.end));
      if (!r.filled) continue;
      const why = [...new Set(proven.map((h) => h.why))].join('; ');
      log(`\n  ${r.filled} English line(s) of a missing part added from ${c.id} (${why})`);
      cues = r.cues;
      main = [...main, ...r.added];
    } catch (e) {
      log(`  not used as another part: ${c.id}: ${e.message}`);
    }
  }
  return { cues, main };
}
