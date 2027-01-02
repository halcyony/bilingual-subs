// How much of a title a file with two languages covers. Such a file is served
// as it is, so one that stops early, or has only one of its languages for a
// stretch, would leave the viewer without lines that other files have.
import { hasBoth } from './detect.js';
import { isSoundOnly } from './merge.js';

// Measured against the other files' lines. Short lines are often left out of a
// two-language file ("Yeah."), a whole stretch is not.
const MIN_SHARE = 0.75;
const MAX_MISSING_IN_A_ROW = 25;

const spoken = (c) => /[\p{L}]/u.test(c.text) && !isSoundOnly(c.text) && !/^\s*[♪♫#]/.test(c.text);

// `cues`: the file's, timed like `lines` (the English lines, or the video's own
// times without text). True when cues with both languages are missing for more
// than a few of them.
export function coversTooLittle(cues, lines) {
  const wanted = lines.some((l) => l.text) ? lines.filter((l) => l.text && spoken(l)) : lines;
  if (!wanted.length) return false;
  const both = cues.filter((c) => hasBoth(c.text)).sort((a, b) => a.start - b.start);
  let from = 0;
  let missing = 0;
  let row = 0;
  for (const l of [...wanted].sort((a, b) => a.start - b.start)) {
    while (from < both.length && both[from].end <= l.start) from++;
    if (from < both.length && both[from].start < l.end) row = 0;
    else {
      missing++;
      if (++row >= MAX_MISSING_IN_A_ROW) return true;
    }
  }
  return missing / wanted.length > 1 - MIN_SHARE;
}

// The same by numbers alone, for a file whose times could not be compared.
export const hasTooFewLines = (cues, count) => count > 0 && cues.filter((c) => hasBoth(c.text)).length < count * (MIN_SHARE - 0.05);
