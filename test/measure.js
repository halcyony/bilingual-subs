// The ruler and the measurement. Made-up times only, no text, no network.
import assert from 'node:assert/strict';
import { rulerCues, measure } from '../src/measure.js';

function random(seed) {
  let a = seed * 2654435761 >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Dialogue: lines of 0.8 to 4.5 s, mostly in quick exchanges, sometimes a long pause.
function film(seed, minutes = 90) {
  const r = random(seed);
  const out = [];
  let t = 5000 + r() * 20000;
  while (t < minutes * 60000) {
    const d = 800 + r() * r() * 3700;
    out.push({ start: Math.round(t), end: Math.round(t + d) });
    const p = r();
    t += d + (p < 0.55 ? 80 + r() * 600 : p < 0.9 ? 700 + r() * 4000 : 5000 + r() * 30000);
  }
  return out;
}

const jitter = (cues, r, ms) => cues.map((c) => ({
  start: Math.max(0, c.start + (r() * 2 - 1) * ms),
  end: c.end + (r() * 2 - 1) * ms,
}));
const moved = (cues, speed, shift) => cues.map((c) => ({ start: c.start * speed + shift, end: c.end * speed + shift }));
const splitJoin = (cues, r) => {
  const out = [];
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    const p = r();
    if (p < 0.15 && c.end - c.start > 1800) {
      const mid = (c.start + c.end) / 2;
      out.push({ start: c.start, end: mid - 40 }, { start: mid + 40, end: c.end });
    } else if (p > 0.85 && cues[i + 1] && cues[i + 1].start - c.end < 700) {
      out.push({ start: c.start, end: cues[++i].end });
    } else out.push(c);
  }
  return out;
};
// Somebody else's timing of the same lines.
const retimed = (cues, r) => cues.map((c) => ({ start: Math.max(0, c.start + (r() - 0.5) * 800), end: c.end + (r() - 0.3) * 800 }));
const sounds = (cues) => {
  const out = [...cues];
  for (let i = 1; i < cues.length; i++) if (cues[i].start - cues[i - 1].end > 3000) out.push({ start: cues[i - 1].end + 500, end: cues[i - 1].end + 2500 });
  return out.sort((a, b) => a.start - b.start);
};
// A picture track's index: a time for every show and every clear.
function pictures(cues, r, replaced = 0.4) {
  const times = [];
  const truth = [];
  for (let i = 0; i < cues.length; i++) {
    let { start, end } = cues[i];
    const next = cues[i + 1]?.start;
    const replace = next !== undefined && next - end < 700 && r() < replaced * 1.8;
    if (replace) end = next;
    truth.push({ start, end });
    times.push(start);
    if (!replace) times.push(end);
  }
  return { truth, track: { kind: 'picture', events: times.map((t) => ({ startMs: t, endMs: null })) } };
}

// name -> (seed) => [ruler, subtitle]; `right` says what measure must answer.
export const CASES = {
  'same file': { right: true, make: (s) => [film(s), film(s)] },
  'jitter 0.25 s': { right: true, make: (s) => [film(s), jitter(film(s), random(s + 1), 250)] },
  '10% lines missing': { right: true, make: (s) => { const r = random(s + 2); return [film(s), film(s).filter(() => r() > 0.1)]; } },
  'lines split or joined': { right: true, make: (s) => [film(s), splitJoin(film(s), random(s + 3))] },
  'timed by somebody else': { right: true, make: (s) => [film(s), retimed(film(s), random(s + 4))] },
  'ruler has sounds': { right: true, make: (s) => [sounds(film(s)), jitter(film(s), random(s + 5), 200)] },
  'ruler has 40% of lines': { right: true, make: (s) => { const r = random(s + 6); return [film(s).filter(() => r() < 0.4), jitter(film(s), r, 200)]; } },
  'picture ruler': { right: true, make: (s) => [rulerCues(pictures(film(s), random(s + 7)).track), retimed(film(s), random(s + 8))] },
  '22 min episode': { right: true, make: (s) => [film(s, 22), jitter(film(s, 22), random(s + 9), 200)] },
  'shift 0.7 s': { right: false, shift: -700, speed: 1, make: (s) => [film(s), moved(film(s), 1, 700)] },
  'shift 0.7 s, retimed': { right: false, shift: -700, speed: 1, make: (s) => [film(s), moved(retimed(film(s), random(s + 10)), 1, 700)] },
  'shift 40 s': { right: false, shift: -40000, speed: 1, make: (s) => [film(s), moved(jitter(film(s), random(s + 11), 200), 1, 40000)] },
  'speed 0.1%': { right: false, speed: 24 / 23.976, make: (s) => [film(s), moved(film(s), 23.976 / 24, 0)] },
  'speed 0.1%, retimed': { right: false, speed: 24 / 23.976, make: (s) => [film(s), moved(retimed(film(s), random(s + 12)), 23.976 / 24, 0)] },
  'speed 25/23.976': { right: false, speed: 25 / 23.976, make: (s) => [film(s), moved(retimed(film(s), random(s + 13)), 23.976 / 25, 0)] },
  'jump 2 s in the middle': { right: false, make: (s) => [film(s), jitter(film(s), random(s + 14), 100).map((c) => (c.start > 45 * 60000 ? { start: c.start + 2000, end: c.end + 2000 } : c))] },
  'first third 200 s off': { right: false, make: (s) => [film(s), jitter(film(s), random(s + 15), 100).map((c) => (c.start < 30 * 60000 ? { start: c.start + 200000, end: c.end + 200000 } : c)).sort((a, b) => a.start - b.start)] },
  'another title': { right: false, other: true, make: (s) => [film(s), film(s + 1000)] },
  'another title, picture ruler': { right: false, other: true, make: (s) => [rulerCues(pictures(film(s), random(s)).track), film(s + 2000)] },
};

export async function run(name, seed) {
  const c = CASES[name];
  const [ruler, cues] = c.make(seed);
  const started = Date.now();
  const m = await measure(ruler, cues);
  let good = m.ok === c.right;
  if (c.speed !== undefined) good &&= Math.abs(m.speed - c.speed) < 1e-9;
  if (c.shift !== undefined) good &&= Math.abs(m.shiftMs - c.shift) <= 300;
  if (c.other) good &&= m.share < 0.7;
  return { m, good, ms: Date.now() - started };
}

async function main() {
  // Text tracks: an end of their own, else the next start, else 4 s.
  assert.deepEqual(rulerCues({ kind: 'text', events: [
    { startMs: 9000, endMs: null }, { startMs: 1000, endMs: 2500 }, { startMs: 7000, endMs: null }, { startMs: 20000, endMs: null },
  ] }), [{ start: 1000, end: 2500 }, { start: 7000, end: 9000 }, { start: 9000, end: 13000 }, { start: 20000, end: 24000 }]);
  assert.deepEqual(rulerCues({ kind: 'picture', events: [] }), []);

  // Pictures: show and clear, then a line replaced by the next without a clear.
  const events = (...t) => ({ kind: 'picture', events: t.map((startMs) => ({ startMs, endMs: null })) });
  assert.deepEqual(rulerCues(events(1000, 3000, 3200, 5500)), [{ start: 1000, end: 3000 }, { start: 3200, end: 5500 }]);
  assert.deepEqual(rulerCues(events(1000, 3000, 5000, 5100, 7300)),
    [{ start: 1000, end: 3000 }, { start: 3000, end: 5000 }, { start: 5100, end: 7300 }]);
  // A lone event after a long gap does not shift the pairing of what follows.
  assert.deepEqual(rulerCues(events(1000, 20000, 22000, 40000, 42500)), [{ start: 20000, end: 22000 }, { start: 40000, end: 42500 }]);
  // Many lines, by how often one replaces the last without a clear. The floors
  // are set under what was reached on 25 Dec 2026; a pause of 2 s and a line of
  // 2 s look alike, so no reading gets all of them.
  for (const [replaced, floor] of [[0, 0.97], [0.1, 0.88], [0.4, 0.65]]) {
    for (const seed of [1, 2, 3]) {
      const { truth, track } = pictures(film(seed), random(seed), replaced);
      const got = rulerCues(track);
      assert.ok(got.every((c) => c.end - c.start >= 400 && c.end - c.start <= 9000));
      const starts = new Set(got.map((c) => c.start));
      const found = truth.filter((c) => starts.has(c.start)).length;
      assert.ok(found / truth.length > floor, `picture lines found: ${found / truth.length} (replaced ${replaced})`);
      assert.ok(found / got.length > floor, `picture starts that are lines: ${found / got.length} (replaced ${replaced})`);
    }
  }

  for (const name of Object.keys(CASES)) {
    for (const seed of [1, 2]) {
      const { m, good, ms } = await run(name, seed);
      const seen = JSON.stringify({ ok: m.ok, speed: m.speed, shiftMs: m.shiftMs, share: m.share.toFixed(2), off: m.points.map((p) => p.offMs), method: m.method });
      assert.ok(good, `${name}, seed ${seed}: ${seen}`);
      assert.equal(m.points.length, 5);
      assert.ok(ms < 3000, `${name}: took ${ms} ms`);
    }
  }

  // The five places, and which way offMs points.
  const late = await measure(film(5), moved(film(5), 1, 700));
  const length = film(5).at(-1).end - film(5)[0].start;
  late.points.forEach((p, i) => {
    assert.ok(Math.abs(p.atMs - (film(5)[0].start + 700 + [0.05, 0.25, 0.5, 0.75, 0.95][i] * length)) < 2000);
    assert.ok(Math.abs(p.offMs - 700) < 150, `offMs ${p.offMs}`);
  });
  assert.equal(late.method, 'starts');

  // A stretch with no ruler lines cannot be judged and does not count as off.
  const holed = film(6).filter((c) => c.start < 10 * 60000 || c.start > 40 * 60000);
  const h = await measure(holed, film(6));
  assert.equal(h.points[1].offMs, null);
  assert.equal(h.ok, true);
  // With fewer than three trusted places nothing is called right.
  const little = await measure(film(6).filter((c) => c.start < 12 * 60000), film(6));
  assert.ok(little.points.filter((p) => p.offMs !== null).length < 3);
  assert.equal(little.ok, false);

  // A part far from the rest is found, not just called unknown.
  const far = (await run('first third 200 s off', 1)).m;
  assert.ok(Math.abs(far.points[0].offMs - 200000) < 500, `offMs ${far.points[0].offMs}`);
  assert.ok(Math.abs(far.points[4].offMs) < 500);

  const none = await measure([], film(1));
  assert.equal(none.ok, false);
  assert.equal(none.share, 0);
  assert.deepEqual(none.points.map((p) => p.offMs), [null, null, null, null, null]);
  assert.equal((await measure(film(1), [])).ok, false);

  console.log('measure: all checks passed');
}

if (process.argv[1]?.endsWith('measure.js')) await main();
