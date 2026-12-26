// The finished SRT as an ASS file with the Chinese line larger than the
// English one: SRT itself has no reliable text size.
import { parse } from './subtitle.js';

const ENGLISH_SIZE = 48;
const CHINESE_SIZE = Math.round(ENGLISH_SIZE * 1.6);
// Arial has no Chinese, so players fetched each character from whichever font
// had it, and simplified ones could come out thinner than the rest (seen on
// Windows, 2026-12-23). YaHei comes with Windows and has them all. Players
// without it choose a font themselves, as before. Normal weight: bold looked
// heavier on Windows than on the owner's phone, whose look he prefers.
const CHINESE = `{\\fnMicrosoft YaHei\\b0}{\\fs${CHINESE_SIZE}}`;
const ENGLISH = `{\\fnArial\\b0}{\\fs${ENGLISH_SIZE}}`;
const HAN = /\p{Script=Han}/u;

const HEADER = `[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,${ENGLISH_SIZE},&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,3,0,2,60,60,50,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

// H:MM:SS.cc, with one digit for the hours.
const MAX_CS = 10 * 3600 * 100 - 1;
function time(cs) {
  const p = (n) => String(n).padStart(2, '0');
  return `${Math.floor(cs / 360000)}:${p(Math.floor(cs / 6000) % 60)}:${p(Math.floor(cs / 100) % 60)}.${p(cs % 100)}`;
}

// Braces and backslashes would be read as ASS commands.
export const clean = (line) => line.replace(/<\/?[a-z][^<>]*>/gi, '').replace(/\\[Nnh]/g, ' ').replace(/[{}\\]/g, '').trim();

// Players wrap at spaces only, which Chinese does not have, so long Chinese
// lines are broken here. Width is counted in Chinese characters (Latin letters
// and digits count half); words are not split, and punctuation does not start
// a line.
const MAX_WIDTH = 22;
const TOKENS = /[\x21-\x7e]+|\s|./gu;
const CLOSING = /^[，。、！？；：…”’」』）》]/;
const widthOf = (t) => (/^[\x00-\x7f]+$/.test(t) ? t.length / 2 : 1);

function wrap(line, max = MAX_WIDTH) {
  const out = [];
  let cur = '';
  let width = 0;
  for (const t of line.match(TOKENS)) {
    if (cur && width + widthOf(t) > max && !CLOSING.test(t)) {
      out.push(cur.trim());
      cur = '';
      width = 0;
    }
    cur += t;
    width += widthOf(t);
  }
  out.push(cur.trim());
  return out.filter(Boolean);
}

// Chinese lines first, each with its own font and size.
function textOf(text) {
  const lines = text.split('\n').map(clean).filter(Boolean);
  const chinese = lines.filter((l) => HAN.test(l)).flatMap((l) => wrap(l));
  const other = lines.filter((l) => !HAN.test(l));
  return [...chinese.map((l) => `${CHINESE}${l}`), ...other.map((l) => `${ENGLISH}${l}`)].join('\\N');
}

// On-screen signs (signs.js), each at its own spot, smaller than the dialogue,
// with the same outline. A few words are shown at the first size; a sign that
// takes more lines than `rows` for a language gets the next one, so that long
// ones don't cover the picture. `zh` and `en` are the characters in a line.
const SIGN_SIZES = [
  { size: 38, zh: 13, en: 34, rows: 1 },
  { size: 31, zh: 16, en: 42, rows: 2 },
  { size: 26, zh: 22, en: 56, rows: Infinity },
];
// The Chinese on a sign, times the English (owner, 26 Dec 2026).
const SIGN_CHINESE = 1.5;

function wrapWords(line, max) {
  const out = [''];
  for (const word of line.split(/\s+/)) {
    if (out.at(-1) && out.at(-1).length + word.length >= max) out.push('');
    out[out.length - 1] += out.at(-1) ? ` ${word}` : word;
  }
  return out;
}

// The spot, moved as far as needed for the whole text to be on the picture.
// The text's size is estimated.
function onPicture({ an, x, y }, lines, size) {
  const em = (l) => [...l].reduce((w, c) => w + (c.codePointAt(0) < 0x2000 ? 0.6 : SIGN_CHINESE), 0);
  const width = Math.min(1920, Math.ceil(Math.max(...lines.map(em)) * size));
  const height = Math.min(1080, Math.ceil(lines.reduce((h, l) => h + (HAN.test(l) ? SIGN_CHINESE : 1), 0) * size * 1.25));
  const column = (an - 1) % 3; // left, centre, right
  const row = Math.floor((an - 1) / 3); // bottom, middle, top
  const within = (v, before, after, max) => Math.round(Math.min(max - after, Math.max(before, v)));
  return {
    x: within(x, (width * column) / 2, (width * (2 - column)) / 2, 1920),
    y: within(y, (height * (2 - row)) / 2, (height * row) / 2, 1080),
  };
}

function signEvent(s) {
  const text = s.text.split('\n').map(clean).filter(Boolean);
  if (!text.length) return '';
  let lines;
  let size;
  for (const step of SIGN_SIZES) {
    ({ size } = step);
    lines = text.flatMap((l) => (HAN.test(l) ? wrap(l, step.zh) : wrapWords(l, step.en)));
    const chinese = lines.filter((l) => HAN.test(l)).length;
    if (Math.max(chinese, lines.length - chinese) <= Math.max(step.rows, 1)) break;
  }
  const an = s.an >= 1 && s.an <= 9 ? s.an : 2;
  const { x, y } = onPicture({ ...s, an }, lines, size);
  const body = lines.map((l) => (HAN.test(l) ? `{\\fnMicrosoft YaHei\\b0}{\\fs${Math.round(size * SIGN_CHINESE)}}${l}` : `{\\fnArial\\b0}{\\fs${size}}${l}`)).join('\\N');
  const start = Math.min(MAX_CS - 1, Math.max(0, Math.round(s.start / 10)));
  const end = Math.min(MAX_CS, Math.max(start + 1, Math.round(s.end / 10)));
  return `Dialogue: 0,${time(start)},${time(end)},Default,,0,0,0,,{\\an${an}\\pos(${x},${y})}${body}\n`;
}

// `textOf` lays out one cue (src/learn.js has its own); `comment` goes into
// the script header; `signs` are drawn besides the cues.
export function toAss(srt, { textOf: layout = textOf, comment = '', signs = [] } = {}) {
  const events = [];
  for (const c of parse(srt)) {
    const text = layout(c.text);
    if (!text) continue;
    const start = Math.min(MAX_CS - 1, Math.max(0, Math.round(c.start / 10)));
    const end = Math.min(MAX_CS, Math.max(start + 1, Math.round(c.end / 10)));
    events.push(`Dialogue: 0,${time(start)},${time(end)},Default,,0,0,0,,${text}\n`);
  }
  return (comment ? HEADER.replace('[Script Info]\n', `[Script Info]\n; ${comment}\n`) : HEADER) + events.join('') + signs.map(signEvent).join('');
}
