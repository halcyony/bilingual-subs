// The optional extra entries: the same subtitle in Traditional Chinese, or with
// a line of pinyin or Jyutping above the Chinese (and, under it, the meaning of
// a four-character idiom). Made from the saved SRT when the link is asked for;
// nothing is stored.
//
// Idiom meanings are from CC-CEDICT (https://cc-cedict.org, CC BY-SA 4.0), by
// way of the npm package cedict-json, shortened here.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import * as OpenCC from 'opencc-js';
import { config } from './config.js';
import { scriptOf, toSimplified } from './detect.js';
import { toAss, clean } from './ass.js';

export const KINDS = ['traditional', 'pinyin', 'jyutping'];

const HAN = /\p{Script=Han}/u;
const FOUR_HAN = /^\p{Script=Han}{4}$/u;

// A file that is already Traditional is not converted again: that could change
// characters that are right as they are.
const isTraditional = (text) => scriptOf(text).script === 'traditional';
const toTaiwan = OpenCC.Converter({ from: 'cn', to: 'tw' });
const toHongKong = OpenCC.Converter({ from: 'cn', to: 'hk' });

// ---- readings ------------------------------------------------------------

// Each of these returns text -> [{ han, text }]: one item per Chinese
// character (its reading), one per run of anything else.
async function pinyinReader() {
  const { pinyin } = await import('pinyin-pro');
  // pinyin-pro picks readings by word in Simplified text only.
  return (line) => pinyin(toSimplified(line), { type: 'all', nonZh: 'consecutive' })
    .map((p) => (p.isZh ? { han: true, text: p.pinyin || p.origin } : { han: false, text: p.origin }));
}

async function jyutpingReader(traditional) {
  const { default: ToJyutping } = await import('to-jyutping');
  // Its word list is Traditional (Hong Kong): Simplified text gets wrong readings.
  return (line) => {
    const out = [];
    for (const [ch, reading] of ToJyutping.getJyutpingList(traditional ? line : toHongKong(line))) {
      if (reading) out.push({ han: true, text: reading });
      else if (HAN.test(ch) || !out.length || out.at(-1).han) out.push({ han: HAN.test(ch), text: ch });
      else out.at(-1).text += ch;
    }
    return out;
  };
}

const OPENING = /^[“‘(《〈「『【[]+$/;
const PUNCTUATION = /^[\p{P}\p{S}]/u;

// Syllables separated by spaces, punctuation in its half-width form against
// the word it belongs to.
function readingLine(items) {
  let out = '';
  let glue = true;
  for (const item of items) {
    const text = item.han ? item.text : item.text.replace(/。/g, '.').replace(/、/g, ',').normalize('NFKC').trim();
    if (!text) continue;
    const opening = !item.han && OPENING.test(text);
    const closing = !item.han && !opening && PUNCTUATION.test(text) && !/^[-–—]/.test(text);
    out += (glue || closing ? '' : ' ') + text;
    glue = opening;
  }
  return out;
}

// ---- idioms --------------------------------------------------------------

const MAX_NOTE = 60;

// The most useful of an entry's senses: the figurative one, else the first
// that is not the literal one. '' when none is left.
function meaningOf(english) {
  const senses = english
    .flatMap((e) => e.split(';'))
    .map((s) => s.replace(/\([^()]*\)/g, ' ').replace(/\s+/g, ' ').replace(/^[\s,.:]+|[\s,:]+$/g, ''))
    .filter((s) => s && !HAN.test(s));
  const fig = senses.find((s) => /^fig\b/i.test(s));
  return (fig?.replace(/^fig\.?\s*/i, '') || senses.find((s) => !/^lit\b/i.test(s)) || senses[0] || '');
}

let idioms; // promise of Map(four characters, either script -> meaning)
function loadIdioms() {
  idioms ??= (async () => {
    const dir = path.dirname(createRequire(import.meta.url).resolve('cedict-json'));
    const all = JSON.parse(await readFile(path.join(dir, 'cedict.json'), 'utf8'));
    const map = new Map();
    for (const e of all) {
      if (!FOUR_HAN.test(e.simplified) || !e.english.some((s) => s.includes('(idiom)'))) continue;
      const meaning = meaningOf(e.english);
      if (!meaning) continue;
      for (const key of [e.simplified, e.traditional]) if (!map.has(key)) map.set(key, meaning);
    }
    return map;
  })().catch((e) => {
    idioms = undefined; // try again next time
    throw e;
  });
  return idioms;
}

function shorten(text) {
  const chars = [...text];
  if (chars.length <= MAX_NOTE) return text;
  const cut = chars.slice(0, MAX_NOTE - 1).join('');
  return `${cut.replace(/\s+\S*$/, '').replace(/[\s,.:]+$/, '')}…`;
}

// "<idiom>: <meaning>" for the first four-character idiom in the line, or null.
export function idiomNote(line, map) {
  for (const run of line.match(/\p{Script=Han}{4,}/gu) || []) {
    const chars = [...run];
    for (let i = 0; i + 4 <= chars.length; i++) {
      const word = chars.slice(i, i + 4).join('');
      const meaning = map.get(word) ?? map.get(toSimplified(word));
      if (meaning) return shorten(`${word}: ${clean(meaning)}`);
    }
  }
  return null;
}

// ---- layout --------------------------------------------------------------

const ROOM = 1800; // of PlayResX 1920, less the margins
const CHINESE_SIZE = 77;
const ENGLISH_SIZE = 48;
const READING_SIZE = 36;
const NOTE_SIZE = 34;

// Each part stays on one line, so a long one is made smaller. `width` is in
// units of the font size.
const fit = (size, width) => Math.min(size, Math.floor(ROOM / Math.max(1, width)));
const hanWidth = (s) => [...s].reduce((w, c) => w + (c.codePointAt(0) < 0x2000 ? 0.55 : 1), 0);
const latinWidth = (s) => [...s].length * 0.53;

const styled = (font, bold, size, text) => `{\\fn${font}\\b${bold}}{\\fs${size}}${text}`;
const chineseText = (s) => styled('Microsoft YaHei', 0, fit(CHINESE_SIZE, hanWidth(s)), s);
const latinText = (size, s) => styled('Arial', 0, fit(size, latinWidth(s)), s);

// Pinyin or Jyutping, Chinese, English: three lines at most, then the note.
const cueText = (read, map) => (text) => {
  const lines = text.split('\n').map(clean).filter(Boolean);
  const chinese = lines.filter((l) => HAN.test(l)).join(' ');
  const english = lines.filter((l) => !HAN.test(l)).join(' ');
  const note = chinese && map ? idiomNote(chinese, map) : null;
  return [
    chinese && latinText(READING_SIZE, readingLine(read(chinese))),
    chinese && chineseText(chinese),
    english && latinText(ENGLISH_SIZE, english),
    note && latinText(NOTE_SIZE, note),
  ].filter(Boolean).join('\\N');
};

// The ASS for one of KINDS from the finished SRT. `signs` (signs.js) are drawn
// as in the usual ASS, without readings.
export async function learnAss(srt, kind, log = () => {}, signs = []) {
  if (kind === 'traditional') {
    if (isTraditional(srt)) return toAss(srt, { signs });
    return toAss(toTaiwan(srt), { signs: signs.map((s) => ({ ...s, text: toTaiwan(s.text) })) });
  }
  const read = kind === 'pinyin' ? await pinyinReader() : await jyutpingReader(isTraditional(srt));
  let map = null;
  if (config.idiomNotes) {
    // Without the dictionary the subtitle still works, just without notes.
    map = await loadIdioms().catch((e) => {
      log(`  idiom notes left out: ${e.message}`);
      return null;
    });
  }
  return toAss(srt, {
    signs,
    textOf: cueText(read, map),
    comment: map ? 'Idiom meanings: CC-CEDICT (cc-cedict.org), CC BY-SA 4.0, shortened.' : '',
  });
}
