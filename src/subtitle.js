// Minimal SRT / VTT / ASS parsing into a common cue list:
//   [{ start, end, text }]  (milliseconds, text lines joined with \n)
// The on-screen signs of an ASS file (signs.js) are not among the cues: they
// come as `signs` on the list, when there are any.

import { fromSsaAlignment, splitAss } from './signs.js';

const TIME = /(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/;

function toMs(h, m, s, frac) {
  return ((+h * 60 + +m) * 60 + +s) * 1000 + Math.round(+frac.padEnd(3, '0').slice(0, 3));
}

// ASS vector drawings ("m 20 0 l 209 0 b 218 0 ...") are shapes, not dialogue.
// SRTs converted from fancy ASS files often keep them as plain text lines.
const DRAWING = /^m\s+-?\d+(\.\d+)?\s+-?\d+(\.\d+)?(\s+([mnlbspc]|-?\d+(\.\d+)?))*\s*$/i;
// Lines that are only box/shape glyphs (■ □ ▲ ●…), leftovers of such drawings.
const SHAPES_ONLY = /^[\s■-◿▀-▟]+$/;

function stripTags(text) {
  return text
    .replace(/<[^>]+>/g, '')
    .replace(/\{\\[^}]*\}/g, '')
    // invisible text-direction marks some sources carry (LRM, RLM, embeddings)
    .replace(/[‎‏‪-‮⁦-⁩]/g, '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !DRAWING.test(l) && !SHAPES_ONLY.test(l))
    .join('\n');
}

const SHORT_TIME = /(\d{1,2}):(\d{2})[,.](\d{1,3})/;

// "00:00:01,000 --> 00:00:02,000" (or the VTT mm:ss.ttt form) → { start, end }.
function timingOf(line) {
  if (!line.includes('-->')) return null;
  const [a, b] = line.split('-->');
  const ma = a.match(TIME) || a.match(SHORT_TIME);
  const mb = b?.match(TIME) || b?.match(SHORT_TIME);
  if (!ma || !mb) return null;
  return {
    start: ma.length === 5 ? toMs(ma[1], ma[2], ma[3], ma[4]) : toMs(0, ma[1], ma[2], ma[3]),
    end: mb.length === 5 ? toMs(mb[1], mb[2], mb[3], mb[4]) : toMs(0, mb[1], mb[2], mb[3]),
  };
}

// Blocks in a WebVTT file that are never dialogue.
const VTT_SKIP = /^\s*(WEBVTT|NOTE|STYLE|REGION)(\s|$)/;
const isNumber = (line) => /^\d+$/.test(line.trim());

// Removes the cue number that ends `lines`, if one does.
function dropNumber(lines) {
  const i = lines.findLastIndex((l) => l.trim());
  if (i >= 0 && isNumber(lines[i])) lines.splice(i);
}

function parseSrtLike(text) {
  const vtt = text.startsWith('WEBVTT');
  const cues = [];
  let cur = null;
  // Lines found after a blank line: still the current cue's text, but the last
  // one may turn out to be the next cue's number.
  let extra = [];
  const push = () => {
    if (!cur) return;
    const body = stripTags(cur.lines.join('\n'));
    if (body) cues.push({ start: cur.start, end: cur.end, text: body });
    cur = null;
  };
  for (const block of text.split(/\n\s*\n/)) {
    if (vtt && VTT_SKIP.test(block)) continue;
    const lines = block.split('\n');
    const first = lines.findIndex(timingOf);
    if (first < 0) {
      // A damaged timing line: what follows it belongs to no cue.
      if (block.includes('-->')) {
        cur?.lines.push(...extra);
        push();
        extra = [];
      } else if (cur) {
        extra.push(...lines);
      }
      continue;
    }
    // What stands above the first timing line: more text of the cue before,
    // then this cue's number (or, in WebVTT, its name).
    const above = lines.slice(0, first);
    const last = above.findLastIndex((l) => l.trim());
    if (last < 0) dropNumber(extra);
    else if (vtt || isNumber(above[last])) above.splice(last);
    cur?.lines.push(...extra, ...above);
    push();
    extra = [];
    // Some files have no blank lines between cues, so every timing line
    // inside a block starts a new cue.
    for (const line of lines.slice(first)) {
      const t = timingOf(line);
      if (t) {
        if (cur) {
          // The line right above a timing line is the next cue's number.
          if (isNumber(cur.lines.at(-1) || '')) cur.lines.pop();
          push();
        }
        cur = { ...t, lines: [] };
      } else {
        cur.lines.push(line);
      }
    }
  }
  dropNumber(extra);
  cur?.lines.push(...extra);
  push();
  return cues;
}

// "a, b, c" after "Format:" as field names.
const fieldNames = (line) => line.replace(/^format\s*:/i, '').split(',').map((s) => s.trim().toLowerCase());

function parseAss(text) {
  const lines = [];
  const styles = new Map();
  const res = {};
  let format = null;
  let styleFormat = null;
  let section = '';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (/^\[.*\]$/.test(line)) {
      section = line.toLowerCase();
      continue;
    }
    const size = line.match(/^PlayRes([XY])\s*:\s*(\d+)/i);
    if (size) res[size[1].toLowerCase()] = Number(size[2]);
    if (/styles\]$/.test(section)) {
      if (/^format\s*:/i.test(line)) styleFormat = fieldNames(line);
      else if (/^style\s*:/i.test(line) && styleFormat) {
        const parts = line.replace(/^style\s*:/i, '').split(',').map((s) => s.trim());
        const get = (k) => Number(parts[styleFormat.indexOf(k)]) || 0;
        const alignment = get('alignment');
        styles.set(parts[styleFormat.indexOf('name')], { alignment: section === '[v4 styles]' ? fromSsaAlignment(alignment) : alignment, marginL: get('marginl'), marginR: get('marginr'), marginV: get('marginv') });
      }
    }
    if (section !== '[events]') continue;
    if (/^format\s*:/i.test(line)) {
      format = fieldNames(line);
      continue;
    }
    if (!/^dialogue\s*:/i.test(line) || !format) continue;
    const parts = line.replace(/^dialogue\s*:/i, '').split(',');
    const fields = parts.slice(0, format.length - 1).map((s) => s.trim());
    fields.push(parts.slice(format.length - 1).join(','));
    const get = (k) => fields[format.indexOf(k)];
    const ts = (s) => {
      const m = s?.match(/(\d+):(\d{2}):(\d{2})[.](\d{1,3})/);
      return m ? toMs(m[1], m[2], m[3], m[4].padEnd(2, '0').padEnd(3, '0')) : null;
    };
    // ASS centiseconds: "0:00:01.50" → 1500ms. padEnd(3) above turns "50" into "500".
    const start = ts(get('start'));
    const end = ts(get('end'));
    if (start == null || end == null) continue;
    const rawText = get('text') || '';
    // ASS shows nothing in braces: override tags and translator's notes.
    const body = stripTags(rawText.replace(/\{[^}]*\}/g, '').replace(/\\[Nn]/g, '\n').replace(/\\h/g, ' '));
    if (body) lines.push({ start, end, style: get('style') || '', effect: get('effect') || '', raw: rawText, text: body, marginL: get('marginl'), marginR: get('marginr'), marginV: get('marginv') });
  }
  // Signs, karaoke and drawings are not dialogue (signs.js).
  const x = res.x || (res.y ? Math.round((res.y * 4) / 3) : 384);
  const y = res.y || (res.x ? Math.round((res.x * 3) / 4) : 288);
  const { dialogue: cues, signs } = splitAss(lines, { styles, res: { x, y } });
  // Bilingual ASS often puts each language in its own Dialogue line with the
  // same timing; fold those into one cue so detection sees both languages.
  cues.sort((x, y) => x.start - y.start || x.end - y.end);
  const merged = [];
  for (const c of cues) {
    const prev = merged[merged.length - 1];
    if (prev && prev.start === c.start && prev.end === c.end) {
      // Outline and fill layers repeat the same text.
      if (!`\n${prev.text}\n`.includes(`\n${c.text}\n`)) prev.text += `\n${c.text}`;
    } else merged.push({ start: c.start, end: c.end, text: c.text });
  }
  return withSigns(merged, signs);
}

// Not enumerable: the list stays a plain list of cues to all who do not ask.
const withSigns = (cues, signs) => (signs?.length ? Object.defineProperty(cues, 'signs', { value: signs }) : cues);

export function parse(text, name = '') {
  const isAss = /\.(ass|ssa)$/i.test(name) || /^\s*\[script info\]/im.test(text.slice(0, 500));
  const cues = isAss ? parseAss(text) : parseSrtLike(text);
  return withSigns(cues.filter((c) => c.end > c.start).sort((a, b) => a.start - b.start), cues.signs);
}

function fmt(ms) {
  ms = Math.max(0, Math.round(ms));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(h)}:${p(m)}:${p(s)},${p(r, 3)}`;
}

// A cue shifted to before 0:00 would be written as a zero-length cue at 0:00;
// cues that end at or before the start of the video are left out.
export function toSrt(cues) {
  return cues.filter((c) => Math.round(c.end) > Math.max(0, Math.round(c.start))).map((c, i) => `${i + 1}\n${fmt(c.start)} --> ${fmt(c.end)}\n${c.text}\n`).join('\n');
}
