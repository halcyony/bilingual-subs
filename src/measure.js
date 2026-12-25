// How well a subtitle sits on the times of the video's own subtitle track (the
// "ruler"). Times in ms. Nothing here reads or changes the text.
//
// Sign rules: a correction is applied as  t * speed + shiftMs.  A point's offMs
// is how late the lines there are (negative: early), as they stand now.
import { align, bestShift, overlapShare } from './align.js';

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// ---- the ruler ----

const MIN_LINE = 400;
const MAX_LINE = 9000;
const TEXT_DEFAULT = 4000;

export function rulerCues(track) {
  const events = [...(track?.events ?? [])].sort((a, b) => a.startMs - b.startMs);
  const timed = events.filter((e) => e.endMs != null && e.endMs > e.startMs).length;
  // A picture track with durations (VobSub, or PGS muxed with them) says itself
  // when each picture goes. Without them, shows and clears have to be paired.
  if (track?.kind === 'picture' && timed < events.length / 2) return pairPictures(events.map((e) => e.startMs));
  const out = [];
  for (let i = 0; i < events.length; i++) {
    const { startMs, endMs } = events[i];
    let end = endMs;
    if (end == null || end <= startMs) {
      let next = i + 1;
      while (next < events.length && events[next].startMs <= startMs) next++;
      end = Math.min(events[next]?.startMs ?? Infinity, startMs + TEXT_DEFAULT);
    }
    out.push({ start: startMs, end });
  }
  return out;
}

// Which events show a picture and which clear it is not in the index. The list
// is cut into runs wherever two events are more than 9 s apart. That is safe
// because no line lasts that long: across such a gap the screen is blank, so
// the next event is a show, and a wrong guess cannot carry into the next run.
// Within a run every gap is either a line (screen on) or a blank, with no two
// blanks in a row, and the run begins and ends with a line. The likeliest such
// reading is taken (a line may also replace the one before without a clear).
// How long this file's lines and blanks are, and how often a line is replaced,
// is learnt from a first reading and used for the next.
function pairPictures(times) {
  let habits = { on: 2.2, onSpread: 0.5, off: 0.7, offSpread: 1.5, replaced: 0.4 };
  let out = [];
  for (let pass = 0; pass < 4; pass++) {
    out = [];
    const blanks = [];
    let replaced = 0;
    let from = 0;
    for (let i = 1; i <= times.length; i++) {
      if (i < times.length && times[i] - times[i - 1] <= MAX_LINE) continue;
      const run = pairRun(times.slice(from, i), habits);
      out.push(...run.lines);
      blanks.push(...run.blanks);
      replaced += run.replaced;
      from = i;
    }
    if (out.length < 20 || blanks.length < 20) break;
    const on = spread(out.map((c) => c.end - c.start));
    const off = spread(blanks);
    habits = {
      on: on.middle,
      onSpread: Math.max(0.35, on.spread),
      off: off.middle,
      offSpread: Math.max(0.6, off.spread),
      replaced: Math.min(0.97, Math.max(0.03, replaced / (replaced + blanks.length))),
    };
  }
  return out.filter((c) => c.end - c.start >= MIN_LINE && c.end - c.start <= MAX_LINE);
}

// Median (in seconds) and spread of the logarithms.
function spread(gaps) {
  const logs = gaps.map((ms) => Math.log(Math.max(ms, 20) / 1000));
  const m = median(logs);
  return { middle: Math.exp(m), spread: Math.sqrt(logs.reduce((s, x) => s + Math.min((x - m) ** 2, 4), 0) / logs.length) };
}

// -log of a log-normal density (seconds), without the constant.
const logNormal = (ms, middle, sigma) => {
  const s = Math.max(ms, 20) / 1000;
  return (Math.log(s / middle) ** 2) / (2 * sigma * sigma) + Math.log(s) + Math.log(sigma);
};
const IMPOSSIBLE = 100;

function pairRun(times, habits) {
  const gaps = times.slice(1).map((t, i) => t - times[i]);
  // A lone event is a clear or a show with no partner: nothing to say.
  if (!gaps.length) return { lines: [], blanks: [], replaced: 0 };
  const onCost = (ms) => (ms < MIN_LINE || ms > MAX_LINE ? IMPOSSIBLE : logNormal(ms, habits.on, habits.onSpread));
  // cost[0]: best reading ending on a line, cost[1]: ending on a blank.
  let cost = [onCost(gaps[0]), Infinity];
  const back = [];
  for (let i = 1; i < gaps.length; i++) {
    const on = onCost(gaps[i]);
    const off = logNormal(gaps[i], habits.off, habits.offSpread);
    const replaced = cost[0] - Math.log(habits.replaced) + on;
    const afterBlank = cost[1] + on;
    const blank = cost[0] - Math.log(1 - habits.replaced) + off;
    const twoBlanks = cost[1] + IMPOSSIBLE + off;
    back.push([replaced <= afterBlank ? 0 : 1, blank <= twoBlanks ? 0 : 1]);
    cost = [Math.min(replaced, afterBlank), Math.min(blank, twoBlanks)];
  }
  const out = { lines: [], blanks: [], replaced: 0 };
  let state = 0;
  for (let i = gaps.length - 1; i >= 0; i--) {
    const before = i ? back[i - 1][state] : 0;
    if (state === 0) {
      out.lines.push({ start: times[i], end: times[i + 1] });
      if (i && before === 0) out.replaced++;
    } else out.blanks.push(gaps[i]);
    state = before;
  }
  out.lines.reverse();
  return out;
}

// ---- measuring ----

const SPEEDS = [1, 24 / 23.976, 23.976 / 24, 25 / 24, 24 / 25, 25 / 23.976, 23.976 / 25];
const FAR_MS = 120000;
const VERY_FAR_MS = 600000; // for a stretch nothing nearer explains
const NEAR_MS = 15000;
const EXACT_MS = 120; // two starts this close came from the same source
const EXACT_SHARE = 0.6;
const MIN_LINES = 8;
const POINTS = [0.05, 0.25, 0.5, 0.75, 0.95];
const WINDOW_MS = 8 * 60000;
const MIN_WINDOW_MS = 3 * 60000;
const MIN_LIFT = 0.4;
const OFF_MS = 500;

const move = (cues, speed, shift) => cues.map((c) => ({ start: c.start * speed + shift, end: c.end * speed + shift }));
const clean = (cues) => cues
  .filter((c) => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start && c.start >= 0)
  .map((c) => ({ start: c.start, end: c.end }))
  .sort((a, b) => a.start - b.start);

function lowerBound(xs, v) {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// The shift at which most starts land on a ruler start, and whether that is
// enough to say both come from one source. Either side may hold only part of
// the lines, so the share is taken of whichever side does better.
function startPeak(rulerStarts, starts) {
  const diffs = [];
  for (const s of starts) {
    for (let i = lowerBound(rulerStarts, s - FAR_MS); i < rulerStarts.length && rulerStarts[i] <= s + FAR_MS; i++) diffs.push(rulerStarts[i] - s);
  }
  diffs.sort((a, b) => a - b);
  let count = 0;
  let at = 0;
  for (let i = 0, j = 0; i < diffs.length; i++) {
    while (diffs[i] - diffs[j] > 2 * EXACT_MS) j++;
    if (i - j + 1 > count) {
      count = i - j + 1;
      at = j;
    }
  }
  if (count < MIN_LINES) return { exact: false, share: 0, shiftMs: 0 };
  const shiftMs = median(diffs.slice(at, at + count));
  const there = lowerBound(rulerStarts, starts.at(-1) + shiftMs + EXACT_MS) - lowerBound(rulerStarts, starts[0] + shiftMs - EXACT_MS);
  const share = Math.min(1, Math.max(count / starts.length, count / Math.max(there, 1)));
  return { exact: share >= EXACT_SHARE, share, shiftMs };
}

// bestShift takes the first of equally good shifts, which leans early when one
// side's lines are longer. Run on mirrored times it finds the last one; the
// middle of the two is taken.
function centredShift(ruler, cues, maxShiftMs) {
  const first = bestShift(ruler, cues, { maxShiftMs, step: 2 });
  const top = Math.ceil(Math.max(ruler.reduce((m, c) => Math.max(m, c.end), 0), cues.reduce((m, c) => Math.max(m, c.end), 0)) / 100) * 100;
  const mirror = (list) => list.map((c) => ({ start: top - c.end, end: top - c.start }));
  const last = -bestShift(mirror(ruler), mirror(cues), { maxShiftMs, step: 2 }).shiftMs;
  const same = last >= first.shiftMs && last - first.shiftMs <= 2000;
  return { shiftMs: same ? (first.shiftMs + last) / 2 : first.shiftMs, overlap: first.overlap };
}

// How much of [from, to] has a line on screen.
function density(cues, from, to) {
  let on = 0;
  let reached = from;
  for (const c of cues) {
    const a = Math.max(c.start, reached);
    const b = Math.min(c.end, to);
    if (b > a) {
      on += b - a;
      reached = b;
    }
  }
  return to > from ? on / (to - from) : 0;
}

// share: time on screen that both have, of whichever side does better.
// lift: the same, counted from what lines placed at random would reach
// (0 = chance, 1 = all), so that very talky films do not pass by density.
function fit(ruler, cues) {
  if (!ruler.length || !cues.length) return { share: 0, lift: 0 };
  const from = cues[0].start;
  const to = cues.reduce((m, c) => Math.max(m, c.end), 0);
  const there = ruler.filter((c) => c.end > from && c.start < to);
  if (!there.length) return { share: 0, lift: 0 };
  const over = (share, chance) => (share - chance) / Math.max(1 - chance, 0.05);
  const a = overlapShare(there, cues);
  const b = overlapShare(cues, there);
  return {
    share: Math.max(a, b),
    lift: Math.max(over(a, density(there, from, to)), over(b, density(cues, from, to))),
  };
}

// The one correction for the whole file: by starts when they match, else by
// time on screen.
function wholeFile(ruler, rulerStarts, cues) {
  let exact = null;
  for (const speed of SPEEDS) {
    const peak = startPeak(rulerStarts, cues.map((c) => c.start * speed));
    if (peak.exact && (!exact || peak.share > exact.share + 0.01)) exact = { speed, shiftMs: peak.shiftMs, share: peak.share };
  }
  if (exact) return { ...exact, exact: true };
  let best = null;
  for (const speed of SPEEDS) {
    const r = centredShift(ruler, move(cues, speed, 0), FAR_MS);
    // Another speed has to be clearly better than none.
    if (!best || r.overlap > best.overlap * (best.speed === 1 ? 1.005 : 1)) best = { speed, ...r };
  }
  return { speed: best.speed, shiftMs: best.shiftMs, exact: false };
}

// Where align() (alass, or the built-in aligner) puts these lines, as one move
// in ms: for a stretch the shift search finds no place for, such as one more
// than two minutes from the rest. Only the stretch is handed over: alass on a
// whole film can take over 5 s. null when it could not run.
async function alignedMove(ruler, part) {
  try {
    const withText = (list) => list.map((c) => ({ ...c, text: 'x' }));
    const { cues: aligned } = await align(withText(ruler), withText(part));
    const dropped = part.length - aligned.length; // only ever from the start
    return aligned.length ? median(aligned.map((c, i) => c.start - part[dropped + i].start)) : null;
  } catch {
    return null;
  }
}

// The lines around `at`, widened towards the neighbours until both sides have
// enough of them.
function stretch(rulerStarts, cues, whole, at, width, first, end) {
  for (const factor of [1, 2, 3]) {
    const w = Math.min(width * factor, end - first);
    const from = Math.max(first, Math.min(at - w / 2, end - w));
    const idx = [];
    for (let i = 0; i < cues.length; i++) if (cues[i].start >= from && cues[i].start <= from + w) idx.push(i);
    const inRuler = lowerBound(rulerStarts, (from + w) * whole.speed + whole.shiftMs) - lowerBound(rulerStarts, from * whole.speed + whole.shiftMs);
    if (idx.length >= MIN_LINES && inRuler >= MIN_LINES) return idx;
  }
  return null;
}

// What has to be added to these (already moved) lines to put them on the ruler.
function localShift(ruler, rulerStarts, part) {
  const peak = startPeak(rulerStarts, part.map((c) => c.start));
  if (peak.exact) return { shiftMs: peak.shiftMs, exact: true };
  const near = centredShift(ruler, part, NEAR_MS);
  const far = centredShift(ruler, part, FAR_MS);
  // Far from the whole file's answer only on clearly stronger evidence.
  return { shiftMs: (far.overlap > 1.25 * near.overlap ? far : near).shiftMs, exact: false };
}

// The speed and shift that explain the five measurements best.
function explain(measured, whole) {
  if (measured.length < 3) return { speed: whole.speed, shiftMs: whole.shiftMs };
  const tries = SPEEDS.map((speed) => {
    const shifts = measured.map((m) => m.correction - (speed - 1) * m.atMs);
    const shiftMs = median(shifts);
    return { speed, shiftMs, error: shifts.reduce((s, x) => s + Math.min(Math.abs(x - shiftMs), 1500), 0) };
  });
  const plain = tries[0];
  const best = tries.reduce((a, b) => (b.error < a.error ? b : a));
  const clearly = best.error < 0.5 * plain.error && plain.error - best.error > 500;
  return clearly ? best : plain;
}

export async function measure(rulerIn, cuesIn) {
  const ruler = clean(rulerIn ?? []);
  const cues = clean(cuesIn ?? []);
  const first = cues[0]?.start ?? 0;
  const end = cues.reduce((m, c) => Math.max(m, c.end), 0);
  const at = POINTS.map((p) => Math.round(first + p * (end - first)));
  if (ruler.length < MIN_LINES || cues.length < MIN_LINES) {
    return { ok: false, speed: 1, shiftMs: 0, share: 0, points: at.map((atMs) => ({ atMs, offMs: null, share: 0 })), method: 'none' };
  }
  const rulerStarts = ruler.map((c) => c.start);
  const whole = wholeFile(ruler, rulerStarts, cues);
  const width = Math.min(WINDOW_MS, Math.max(MIN_WINDOW_MS, (end - first) / 5));

  let byStarts = whole.exact;
  const places = at.map((atMs) => {
    const idx = stretch(rulerStarts, cues, whole, atMs, width, first, end);
    if (!idx) return { atMs, part: null, share: 0, found: null };
    const part = move(idx.map((i) => cues[i]), whole.speed, whole.shiftMs);
    const local = localShift(ruler, rulerStarts, part);
    const { share, lift } = fit(ruler, move(part, 1, local.shiftMs));
    return { atMs, part, share, found: local.exact || lift >= MIN_LIFT ? local : null };
  });

  // A stretch with no place while others have one may be a long way off. With
  // none placed at all this is another film, and alass is not worth its time.
  if (places.some((p) => p.found)) {
    for (const p of places) {
      if (p.found || !p.part) continue;
      // A plain search over ten minutes, and align() for what that cannot see.
      const tries = [centredShift(ruler, p.part, VERY_FAR_MS).shiftMs];
      const aligned = await alignedMove(ruler, p.part);
      if (aligned !== null) tries.push(aligned + centredShift(ruler, move(p.part, 1, aligned), NEAR_MS).shiftMs);
      let best = null;
      for (const shiftMs of tries) {
        const f = fit(ruler, move(p.part, 1, shiftMs));
        if (f.lift >= MIN_LIFT && (!best || f.lift > best.lift)) best = { ...f, shiftMs };
      }
      if (best) Object.assign(p, { share: best.share, found: { shiftMs: best.shiftMs, exact: false } });
    }
  }

  const measured = [];
  const points = places.map(({ atMs, share, found }) => {
    if (!found) return { atMs, offMs: null, share };
    if (!found.exact) byStarts = false;
    const correction = (whole.speed - 1) * atMs + whole.shiftMs + found.shiftMs;
    measured.push({ atMs, correction });
    return { atMs, offMs: Math.round(-correction), share };
  });

  const { speed, shiftMs } = explain(measured, whole);
  const overall = fit(ruler, move(cues, speed, shiftMs));
  const trusted = points.filter((p) => p.offMs !== null);
  return {
    ok: overall.lift >= MIN_LIFT && trusted.length >= 3 && trusted.every((p) => Math.abs(p.offMs) <= OFF_MS),
    speed,
    shiftMs: Math.round(shiftMs),
    share: overall.share,
    points,
    method: byStarts ? 'starts' : 'overlap',
  };
}
