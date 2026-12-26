// On-screen signs (v0.23-M1): a phone screen, a signboard. They are kept apart
// from the dialogue, so that they are never merged, aligned or scored with it,
// and are drawn at their own spot in ASS entries. A sign is
//   { start, end (ms), text, an (1 to 9), x, y (on a 1920x1080 picture) }
// splitAss() is the one place that says which lines of an ASS track are signs,
// for downloaded files (subtitle.js) and tracks inside the video (builtin.js).

const WIDTH = 1920;
const HEIGHT = 1080;
// A file that names no picture size (ASS's own default).
const DEFAULT_RES = { x: 384, y: 288 };
// Used to guess the size where a track's header is not read (builtin.js).
const COMMON_RES = [DEFAULT_RES, { x: 640, y: 360 }, { x: 640, y: 480 }, { x: 848, y: 480 }, { x: 1280, y: 720 }, { x: 1920, y: 1080 }];

const MAX_AT_ONCE = 4;
const MAX_SIGNS = 400;
const MIN_SIGN_MS = 200; // shorter is one step of an animation
const MIN_SRT_MS = 700;
const FRAME_MS = 250; // a line this short is a frame of an animation
const GAP_MS = 50;
const NEAR_PX = 150;
const SAME_SPOT_PX = 200;

// Whole words of a style name, so "Designer" and "Lyrica" are not caught:
// "OP", "ED-romaji", "OPSigns", "Signs2" are.
const SIGN_WORDS = /^(signs?|signboards?|typeset|karaoke|kara|romaji|lyrics?|songs?|opening|ending|op|ed)$/;
export const isSignStyle = (name) => String(name || '')
  .replace(/([a-z])([A-Z])/g, '$1 $2')
  .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
  .split(/[^A-Za-z]+/)
  .some((word) => SIGN_WORDS.test(word.toLowerCase()));

const DIALOGUE_NAME = /default|dialog|main|italic|narrat|flashback|thought|^alt|^top$/i;
const KARAOKE_TAG = /\\(k|K|kf|ko)\d/;
const DRAWING_TAG = /\\p[1-9]/;
const NUMBER = '\\s*(-?\\d+(?:\\.\\d+)?)\\s*';
const POSITION = new RegExp(`\\\\(?:pos|move)\\s*\\(${NUMBER},${NUMBER}`);

// SSA numbers the alignment differently: 1-3 bottom, 5-7 top, 9-11 middle.
export const fromSsaAlignment = (a) => (a >= 9 ? a - 5 : a >= 5 ? a + 2 : a);

// "a, b, c" after "Format:" as field names.
export const fieldNames = (line) => line.replace(/^format\s*:/i, '').split(',').map((s) => s.trim().toLowerCase());

// The picture size and styles an ASS file or track says it uses:
// { res: { x, y }, styles: Map(name -> { alignment (1 to 9), marginL, marginR, marginV }) }.
export function assHeader(text) {
  const styles = new Map();
  const size = {};
  let format = null;
  let section = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^\[.*\]$/.test(line)) section = line.toLowerCase();
    if (section === '[events]') continue;
    const m = line.match(/^PlayRes([XY])\s*:\s*(\d+)/i);
    if (m) size[m[1].toLowerCase()] = Number(m[2]);
    if (!/styles\]$/.test(section)) continue;
    if (/^format\s*:/i.test(line)) format = fieldNames(line);
    else if (/^style\s*:/i.test(line) && format) {
      const parts = line.replace(/^style\s*:/i, '').split(',').map((s) => s.trim());
      const get = (k) => Number(parts[format.indexOf(k)]) || 0;
      const alignment = get('alignment');
      styles.set(parts[format.indexOf('name')], { alignment: section === '[v4 styles]' ? fromSsaAlignment(alignment) : alignment, marginL: get('marginl'), marginR: get('marginr'), marginV: get('marginv') });
    }
  }
  const x = size.x || (size.y ? Math.round((size.y * 4) / 3) : DEFAULT_RES.x);
  const y = size.y || (size.x ? Math.round((size.x * 3) / 4) : DEFAULT_RES.y);
  return { res: { x, y }, styles };
}

function alignmentOf(raw, style) {
  const an = raw.match(/\\an([1-9])/);
  if (an) return Number(an[1]);
  const a = raw.match(/\\a(10|11|[1-3]|[5-7]|9)(?!\d)/);
  if (a) return fromSsaAlignment(Number(a[1]));
  return style?.alignment >= 1 && style.alignment <= 9 ? style.alignment : 2;
}

const positionOf = (raw) => {
  const m = raw.match(POSITION);
  return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
};

function guessRes(points) {
  const x = Math.max(0, ...points.map((p) => p.x));
  const y = Math.max(0, ...points.map((p) => p.y));
  return COMMON_RES.find((r) => x <= r.x && y <= r.y) || COMMON_RES.at(-1);
}

// Where a line stands, in the file's own units: its \pos or \move start, else
// the place its alignment and margins give.
function anchorOf(line, style, an, res) {
  if (line.pos) return line.pos;
  const margin = (k) => Number(line[k]) || Number(style?.[k]) || 10;
  const column = (an - 1) % 3;
  const row = Math.floor((an - 1) / 3);
  return {
    x: column === 0 ? margin('marginL') : column === 2 ? res.x - margin('marginR') : res.x / 2,
    y: row === 0 ? res.y - margin('marginV') : row === 2 ? margin('marginV') : res.y / 2,
  };
}

const clamp = (v, max) => Math.min(max, Math.max(0, Math.round(v)));

const usualSpot = (p, res) => Math.abs(p.x / res.x - 0.5) <= 0.15 && (p.y >= 0.8 * res.y || p.y <= 0.2 * res.y);

const near = (a, b, px) => Math.hypot(a.x - b.x, a.y - b.y) <= px;

// Lines repeating the same words one after another (frame by frame, or in
// layers) become one sign with the whole time span, at the first one's spot.
function joinFrames(signs) {
  const out = [];
  const open = new Map(); // style and words -> signs that may still go on
  for (const s of [...signs].sort((a, b) => a.start - b.start || a.end - b.end)) {
    const key = `${s.style}\n${s.text}`;
    const list = open.get(key) || [];
    const frame = s.end - s.start <= FRAME_MS;
    const same = list.find((o) => s.start <= o.sign.end + GAP_MS && (near(o.last, s, NEAR_PX) || (frame && o.frame)));
    if (same) {
      same.sign.end = Math.max(same.sign.end, s.end);
      same.last = s;
      same.frame = frame;
    } else {
      const { style, ...sign } = s;
      out.push(sign);
      list.push({ sign, last: s, frame });
      open.set(key, list);
    }
  }
  return out.filter((s) => s.end - s.start >= MIN_SIGN_MS);
}

// How many lines carry a position, frames of one animation counted once.
function mostlyPositioned(lines) {
  const ends = new Map();
  let all = 0;
  let placed = 0;
  for (const l of [...lines].sort((a, b) => a.start - b.start)) {
    const key = `${l.style}\n${l.text}`;
    if (!(ends.get(key) >= l.start - GAP_MS)) {
      all++;
      if (l.pos) placed++;
    }
    ends.set(key, Math.max(ends.get(key) || 0, l.end));
  }
  return placed > all / 2;
}

// `lines`: every event of one track, { start, end, style, effect, raw (the text
// with its tags), text (the words alone), marginL, marginR, marginV }.
// `styles`: Map(name -> { alignment (1 to 9), marginL, marginR, marginV }).
// `res`: { x, y } from the file's header; null when the header was not read.
// Returns { dialogue: the lines, as given; signs }. Karaoke, effect lines and
// drawings are in neither.
export function splitAss(lines, { styles = new Map(), res = DEFAULT_RES } = {}) {
  const shown = lines.filter((l) => l.text && !DRAWING_TAG.test(l.raw) && !/^\s*(fx|karaoke)/i.test(l.effect || ''));
  // A track timed word by word throughout is its dialogue, not karaoke.
  const byWord = shown.filter((l) => KARAOKE_TAG.test(l.raw) && !isSignStyle(l.style)).length > shown.length / 2;
  const words = shown
    .filter((l) => byWord || !KARAOKE_TAG.test(l.raw))
    .map((line) => ({ line, start: line.start, end: line.end, style: line.style || '', text: line.text, pos: positionOf(line.raw), named: isSignStyle(line.style) }));
  const size = res || guessRes(words.flatMap((l) => (l.pos ? [l.pos] : [])));

  const ordinary = words.filter((l) => !l.named);
  const track = mostlyPositioned(ordinary);
  const counts = new Map(); // style -> { plain, placed }
  for (const l of ordinary) {
    const c = counts.get(l.style) || { plain: 0, placed: 0 };
    if (l.pos) c.placed++;
    else c.plain++;
    counts.set(l.style, c);
  }
  const main = [...counts].sort((a, b) => b[1].plain - a[1].plain)[0]?.[0];
  const spoken = (style) => style === main || DIALOGUE_NAME.test(style) || counts.get(style).plain > counts.get(style).placed;

  const dialogue = [];
  const signs = [];
  for (const l of words) {
    const style = styles.get(l.style);
    const an = alignmentOf(l.line.raw, style);
    if (!l.named && (track || !l.pos || (usualSpot(l.pos, size) && spoken(l.style)))) {
      dialogue.push(l.line);
      continue;
    }
    const at = anchorOf({ ...l.line, pos: l.pos }, style, an, size);
    signs.push({ start: l.start, end: l.end, text: l.text, style: l.style, an, x: clamp((at.x * WIDTH) / size.x, WIDTH), y: clamp((at.y * HEIGHT) / size.y, HEIGHT) });
  }
  return { dialogue, signs: joinFrames(signs) };
}

export const shiftSigns = (signs, ms) => signs
  .map((s) => ({ ...s, start: Math.max(0, Math.round(s.start + ms)), end: Math.round(s.end + ms) }))
  .filter((s) => s.end > s.start);

// The correction a file's cues were given, applied to its signs: `from` are the
// cues before, `to` after, in the same order (`to` may lack some at the start).
export function retime(signs, from, to) {
  const skipped = (from?.length ?? 0) - (to?.length ?? 0);
  if (!signs?.length || !to?.length || skipped < 0 || from === to) return signs || [];
  const pairs = to
    .map((c, i) => ({ at: from[skipped + i].start, by: c.start - from[skipped + i].start, start: c.start }))
    .filter((p) => p.start > 0) // held at 0:00: not its real correction
    .sort((a, b) => a.at - b.at);
  if (!pairs.length) return signs;
  const first = pairs[0];
  const last = pairs.at(-1);
  // Beyond the first and last line, a change of speed goes on.
  let slope = last.at > first.at ? (last.by - first.by) / (last.at - first.at) : 0;
  if (pairs.some((p) => Math.abs(p.by - first.by - slope * (p.at - first.at)) > 50)) slope = 0;
  const byAt = (t) => {
    let low = 0;
    let high = pairs.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (pairs[mid].at <= t) low = mid + 1;
      else high = mid;
    }
    const a = pairs[low - 1];
    const b = pairs[low];
    if (!a || !b) return (a || b).by + slope * (t - (a || b).at);
    // A cut between the two (more than the change of speed explains): the nearer line's.
    if (Math.abs(b.by - a.by - slope * (b.at - a.at)) > 1000) return t - a.at < b.at - t ? a.by : b.by;
    return a.by + ((b.by - a.by) * (t - a.at)) / (b.at - a.at || 1);
  };
  return signs.flatMap((s) => {
    const start = byAt(s.start);
    const end = byAt(s.end);
    const moved = { ...s, start: Math.max(0, Math.round(s.start + start)), end: Math.round(s.end + (Math.abs(end - start - slope * (s.end - s.start)) > 1000 ? start : end)) };
    return moved.end > moved.start ? [moved] : [];
  });
}

const overlap = (a, b) => Math.min(a.end, b.end) - Math.max(a.start, b.start);

const HAN = /\p{Script=Han}/u;
const length = (s) => s.end - s.start;

// The Chinese signs that say what the English one `e` says: at the same time
// and spot (several when they follow each other), or, as files place signs
// differently, the only one at that time when `e` is the only English one too.
function twinsOf(e, zh, en) {
  const away = (z) => Math.hypot(z.x - e.x, z.y - e.y);
  const spot = zh.filter((z) => overlap(z, e) >= 0.5 * Math.min(length(z), length(e)) && near(z, e, SAME_SPOT_PX));
  const twins = [];
  for (const z of spot.sort((p, q) => away(p) - away(q))) if (!twins.some((t) => overlap(t, z) > 0)) twins.push(z);
  if (twins.length) return twins;
  const same = (p, q) => overlap(p, q) >= 0.6 * Math.max(length(p), length(q));
  const z = zh.filter((x) => overlap(x, e) > 0);
  return z.length === 1 && same(z[0], e) && en.filter((x) => overlap(x, z[0]) > 0).length === 1 ? z : [];
}

// A Chinese sign with its English under it: once for each English one when
// several follow each other while it stays.
function withEnglish(z, list) {
  if (!list.length || !z.text.split('\n').every((l) => HAN.test(l))) return [z];
  const parts = [];
  for (const e of [...list].sort((p, q) => p.start - q.start)) {
    const last = parts.at(-1);
    if (last && e.start < last.from + MIN_SRT_MS) last.texts.push(e.text);
    else parts.push({ from: last ? e.start : z.start, texts: [e.text] });
  }
  return parts.map((p, i) => ({ ...z, start: p.from, end: parts[i + 1]?.from ?? z.end, text: [z.text, ...new Set(p.texts)].join('\n') }));
}

// The signs of one result, Chinese above English in one sign where both files
// have it (owner, 26 Dec 2026), else the language there is. A Chinese sign that
// brings its own English keeps that. At most MAX_AT_ONCE on screen and
// MAX_SIGNS in all; the shortest go first.
export function combineSigns(chinese = [], en = []) {
  const english = new Map(chinese.map((z) => [z, []]));
  const others = en.filter((e) => {
    const twins = twinsOf(e, chinese, en);
    for (const z of twins) english.get(z).push(e);
    return !twins.length;
  });
  const zh = chinese.flatMap((z) => withEnglish(z, english.get(z)));
  const kept = [];
  for (const s of [...zh, ...others].sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start)) {
    if (kept.length === MAX_SIGNS) break;
    const with_ = kept.filter((k) => overlap(k, s) > 0);
    const moments = [s.start, ...with_.map((k) => k.start).filter((t) => t > s.start)];
    if (moments.every((t) => with_.filter((k) => k.start <= t && k.end > t).length < MAX_AT_ONCE)) kept.push(s);
  }
  return kept.sort((a, b) => a.start - b.start || a.y - b.y);
}

// Signs in one language only get the other one (v0.25-M1, translate.js). A line
// is Chinese with a Han character in it, English with Latin letters and none;
// with kana or Hangul it is neither. So a name in Latin letters inside a
// Chinese line is not English.
const OTHER_SCRIPT = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const LATIN = /\p{Script=Latin}/u;

// What a sign lacks, and the text to translate it from: { to: 'zh' | 'en',
// source }, or null (it has both, or neither).
function lacking(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l && !OTHER_SCRIPT.test(l));
  const zh = lines.filter((l) => HAN.test(l));
  const en = lines.filter((l) => !HAN.test(l) && LATIN.test(l));
  if (zh.length && !en.length) return { to: 'en', source: zh.join(' ') };
  if (en.length && !zh.length) return { to: 'zh', source: en.join(' ') };
  return null;
}

// The distinct texts to translate into each language, the longest on screen
// (all showings together) first.
export function textsToTranslate(signs) {
  const shown = { zh: new Map(), en: new Map() };
  for (const s of signs) {
    const need = lacking(s.text);
    if (need) shown[need.to].set(need.source, (shown[need.to].get(need.source) || 0) + s.end - s.start);
  }
  const ordered = (map) => [...map].sort((a, b) => b[1] - a[1]).map(([text]) => text);
  return { zh: ordered(shown.zh), en: ordered(shown.en) };
}

// The signs with their translations ({ zh, en }: Map of source to
// translation), Chinese above English. The sign's own text stays as it is.
export function addTranslations(signs, translations) {
  return signs.map((s) => {
    const need = lacking(s.text);
    const added = need && translations[need.to].get(need.source);
    if (!added) return s;
    return { ...s, text: need.to === 'zh' ? `${added}\n${s.text}` : `${s.text}\n${added}` };
  });
}

const TIMING = /(\d+):(\d\d):(\d\d),(\d{3}) --> (\d+):(\d\d):(\d\d),(\d{3})/;
const ms = (h, m, s, f) => ((+h * 60 + +m) * 60 + +s) * 1000 + +f;
const clock = (t) => {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(t / 3600000))}:${p(Math.floor(t / 60000) % 60)}:${p(Math.floor(t / 1000) % 60)},${p(t % 1000, 3)}`;
};

// A finished SRT (as toSrt writes it) with signs added in the time no dialogue
// uses, never on a dialogue cue. A sign with under MIN_SRT_MS free is left
// out. Signs free at the same time share one cue. Dialogue is not touched.
export function srtWithSigns(srt, signs) {
  if (!signs?.length) return srt;
  const cues = srt.split(/\n{2,}/).flatMap((block) => {
    const lines = block.replace(/\n+$/, '').split('\n');
    const i = lines.findIndex((l) => TIMING.test(l));
    if (i < 0) return [];
    const t = lines[i].match(TIMING);
    return [{ start: ms(...t.slice(1, 5)), end: ms(...t.slice(5, 9)), body: lines.slice(i + 1).join('\n') }];
  });
  const busy = [...cues].sort((a, b) => a.start - b.start);
  const free = [];
  for (const sign of signs) {
    let best = null;
    let at = sign.start;
    for (const c of [...busy, { start: sign.end, end: sign.end }]) {
      if (c.end < at) continue;
      const end = Math.min(c.start, sign.end);
      if (end - at >= MIN_SRT_MS && (!best || end - at > best.end - best.start)) best = { start: at, end, texts: [sign.text] };
      at = Math.max(at, c.end);
      if (at >= sign.end) break;
    }
    if (best) free.push(best);
  }
  if (!free.length) return srt;
  const shared = [];
  for (const f of free.sort((a, b) => a.start - b.start)) {
    const last = shared.at(-1);
    if (last && f.start < last.end) {
      last.end = Math.max(last.end, f.end);
      if (!last.texts.includes(f.texts[0])) last.texts.push(f.texts[0]);
    } else shared.push(f);
  }
  return [...cues, ...shared.map((f) => ({ start: f.start, end: f.end, body: f.texts.join('\n') }))]
    .sort((a, b) => a.start - b.start)
    .map((c, i) => `${i + 1}\n${clock(c.start)} --> ${clock(c.end)}\n${c.body}\n`)
    .join('\n');
}

// Where a saved subtitle's signs are kept: beside it.
export const signsFileOf = (srtFile) => srtFile.replace(/\.srt$/, '.signs.json');
