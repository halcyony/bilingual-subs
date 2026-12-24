// Easier reading on a TV (v0.18-M4): cue ends and repeats only. Starts and
// text never change, and the input is not modified. Measured in
// lead/reports/layout-2026-12-25.md.

import { config } from './config.js';

export const DEFAULTS = {
  minMs: 1000, // shortest time a cue should show
  maxMs: 6000, // a cue is never lengthened beyond this duration
  zhPerSecond: 9, // Chinese characters read in a second
  enPerSecond: 20, // English letters and digits read in a second
  gapMs: 120, // shorter gaps are closed; repeats up to this far apart are one
};

const HAN = /\p{Script=Han}/gu;
const LETTER = /(?!\p{Script=Han})[\p{L}\p{N}]/gu;
// {\an8} and the like, <i>, <font ...>: placed or styled on purpose.
const TAG = /\{\\|<\/?[a-z][^<>]*>/i;

const count = (text, re) => text.match(re)?.length ?? 0;

/**
 * The time a cue's text needs, between minMs and maxMs. The two languages are
 * read as alternatives: the slower one decides. Spaces and punctuation don't
 * count. A line with Chinese in it is Chinese, any names or numbers included.
 */
export function readingMs(text, options = {}) {
  const o = { ...DEFAULTS, ...options };
  let zh = 0;
  let en = 0;
  for (const line of text.split('\n')) {
    const han = count(line, HAN);
    const other = count(line, LETTER) / o.enPerSecond;
    if (han) zh += han / o.zhPerSecond + other;
    else en += other;
  }
  return Math.min(o.maxMs, Math.max(o.minMs, Math.ceil(Math.max(zh, en) * 1000)));
}

/**
 * `cues` ([{ start, end, text }], milliseconds) made easier to read:
 *  - two cues with the same text at most gapMs apart become one;
 *  - a cue too short to read is lengthened into the free time after it;
 *  - a gap under gapMs is closed, so the text doesn't blink.
 * A cue that overlaps another, carries a position or italics tag, or has more
 * than two lines is left as it is. Returns { cues, counts }, cues in the order
 * given; counts is { lengthened, gapsClosed, merged }.
 */
export function layout(cues, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const counts = { lengthened: 0, gapsClosed: 0, merged: 0 };
  const byStart = cues.map((c, i) => ({ cue: { ...c }, i })).sort((a, b) => a.cue.start - b.cue.start || a.i - b.i);

  // Overlaps are judged on the cues as given.
  let busyUntil = -Infinity;
  for (let k = 0; k < byStart.length; k++) {
    const x = byStart[k];
    const { start, end, text } = x.cue;
    const overlaps = start < busyUntil || byStart[k + 1]?.cue.start < end;
    x.asIs = overlaps || TAG.test(text) || text.split('\n').length > 2;
    busyUntil = Math.max(busyUntil, end);
  }

  // Repeats first, so the joined cue is what gets measured.
  const kept = [];
  for (const x of byStart) {
    const last = kept.at(-1);
    if (last && !last.asIs && !x.asIs && last.cue.text === x.cue.text && x.cue.start - last.cue.end <= o.gapMs) {
      last.cue.end = x.cue.end;
      counts.merged++;
    } else kept.push(x);
  }

  for (let k = 0; k < kept.length; k++) {
    const { cue, asIs } = kept[k];
    if (asIs) continue;
    const next = kept[k + 1]?.cue.start ?? Infinity;
    const wanted = Math.min(cue.start + readingMs(cue.text, o), next);
    if (wanted > cue.end) {
      cue.end = wanted;
      counts.lengthened++;
    }
    const gap = next - cue.end;
    if (gap > 0 && gap < o.gapMs) {
      cue.end = next;
      counts.gapsClosed++;
    }
  }

  return { cues: kept.sort((a, b) => a.i - b.i).map((x) => x.cue), counts };
}

/** layout() as the finished subtitles get it: as they are with EASY_READING=false. */
export function readable(cues, log = () => {}, on = config.easyReading) {
  if (!on) return cues;
  const { cues: out, counts } = layout(cues);
  log(`== Easier reading: ${counts.lengthened} line(s) kept longer, ${counts.gapsClosed} small gap(s) closed`);
  return out;
}
