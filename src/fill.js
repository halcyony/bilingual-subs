// Fills English lines that got no Chinese from another human Chinese file of
// the same video. Files often skip short lines (shouts, names) that another
// translator did write down.
import { chineseLines, isSoundOnly } from './merge.js';
import { toSimplified } from './detect.js';

const HAN = /\p{Script=Han}/u;
export const zhOnly = (list) => list.map((c) => ({ start: c.start, end: c.end, text: chineseLines(c.text) })).filter((c) => c.text);
const overlap = (a, b) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));

// How alike two Chinese lines are, 0..1: shared characters over the shorter
// line's. Script and punctuation don't count.
const chars = (text) => [...toSimplified(text)].filter((c) => HAN.test(c));
export function alike(a, b) {
  const x = chars(a);
  const y = chars(b);
  if (!x.length || !y.length) return 0;
  const left = [...y];
  let same = 0;
  for (const c of x) {
    const i = left.indexOf(c);
    if (i >= 0) {
      same++;
      left.splice(i, 1);
    }
  }
  return same / Math.min(x.length, y.length);
}

// Lines of both files that are on screen together: [{ at, alike }]. Lines of
// one or two characters say too little.
export function comparePairs(main, other) {
  const pairs = [];
  let from = 0;
  for (const m of main) {
    if (chars(m.text).length < 3) continue;
    while (from < other.length && other[from].end < m.start - 30000) from++;
    let best = null;
    for (let i = from; i < other.length && other[i].start < m.end; i++) {
      const ov = overlap(m, other[i]);
      if (ov > 0 && chars(other[i].text).length >= 3 && (!best || ov > best.ov)) best = { ov, o: other[i] };
    }
    if (best && best.ov >= 0.5 * Math.min(m.end - m.start, best.o.end - best.o.start)) pairs.push({ at: m.start, alike: alike(m.text, best.o.text) });
  }
  return pairs;
}
// Two files of one video agree on most lines (64 to 100% on 5 real films and
// episodes), files of different titles on 1 to 4%, even when their timing
// happens to fit. See NOTES.md.
const ALIKE = 1 / 3;
const MIN_SHARE = 0.3;
const MIN_PAIRS = 20;
// Around the line itself more of them must, so a scene that sits elsewhere in
// the other file adds nothing, also next to one that fits.
const NEAR_MS = 60000;
const NEAR_SHARE = 0.5;
const MIN_NEAR_PAIRS = 3;
// A line the main file already has this close by (another word order, another
// split) is not added again.
const REPEAT_MS = 8000;
const REPEAT_ALIKE = 0.6;

// Subtitle files also carry text nobody says: credits of the subtitle group,
// signs and place names. Credits are known by their words; a sign shows as far
// more Chinese than the English line has words for.
const CREDITS = /字幕|翻译|校对|校對|翻譯|听译|聽譯|时间轴|時間軸|压制|壓制|制作组|製作組|论坛|論壇|仅供|僅供|禁止|www\.|https?:/i;
const WORD = /[a-z][a-z'’]*/gi;
function couldSay(english, chinese) {
  const words = (english.match(WORD) || []).length;
  return words > 0 && chars(chinese).length <= 2 + 3 * words && !CREDITS.test(chinese);
}

const agrees = (pairs, min, share) => pairs.length >= min && pairs.filter((p) => p.alike >= ALIKE).length >= share * pairs.length;

// `cues`: merged output ("Chinese\nEnglish"). `main`: the Chinese cues it was
// made from, `other`: those of another file, both in the output's timing.
// Returns { cues, filled, added }: `added` are the lines taken from `other`.
// Only cues without Chinese change.
export function fillGaps(cues, main, other) {
  const mine = zhOnly(main);
  const theirs = zhOnly(other).sort((a, b) => a.start - b.start);
  const pairs = comparePairs(mine, theirs);
  if (!agrees(pairs, MIN_PAIRS, MIN_SHARE)) return { cues, filled: 0, added: [] };

  return place(cues, theirs, (z) => agrees(pairs.filter((p) => Math.abs(p.at - z.start) <= NEAR_MS), MIN_NEAR_PAIRS, NEAR_SHARE)
    && !mine.some((m) => m.start < z.end + REPEAT_MS && m.end > z.start - REPEAT_MS && alike(m.text, z.text) >= REPEAT_ALIKE));
}

// Puts Chinese lines on the output cues that have none: each line on the cue it
// overlaps most, unless `accept(line, cue)` says no. Also used by parts.js.
export function place(cues, lines, accept) {
  const add = new Map();
  const added = [];
  for (const z of lines) {
    let best = -1;
    let bestOv = 0;
    cues.forEach((c, i) => {
      const ov = overlap(c, z);
      if (ov > bestOv) {
        bestOv = ov;
        best = i;
      }
    });
    const cue = cues[best];
    if (!cue || HAN.test(cue.text) || isSoundOnly(cue.text)) continue;
    if (!couldSay(cue.text, z.text)) continue;
    if (bestOv < 0.5 * Math.min(z.end - z.start, cue.end - cue.start)) continue;
    if (!accept(z, cue)) continue;
    add.set(best, [...(add.get(best) || []), z.text]);
    added.push(z);
  }
  return {
    cues: cues.map((c, i) => (add.has(i) ? { ...c, text: `${add.get(i).join(' ')}\n${c.text}` } : c)),
    filled: add.size,
    added,
  };
}
