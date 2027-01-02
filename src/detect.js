import * as OpenCC from 'opencc-js';
import { COMMON } from './encoding.js';

const t2s = OpenCC.Converter({ from: 't', to: 'cn' });
// Character by character: phrases that differ between regions (軟體/软件)
// are not changed.
export const toSimplified = (text) => t2s(text);

// Characters that are right in Simplified text too (乾隆, 著名), though the
// conversion may change them.
const EITHER = new Set('乾著瞭藉徵覆於');
// Simplified files sometimes carry Traditional stretches, pasted in from
// another file. A line is one when several characters, or much of a short line,
// are Traditional only.
export function tidyScript(text, script) {
  if (script === 'traditional') return toSimplified(text);
  return text.split('\n').map((line) => {
    const han = (line.match(CJK) || []).filter((ch) => !EITHER.has(ch));
    if (!han.length) return line;
    const changed = han.filter((ch) => t2s(ch) !== ch).length;
    return changed >= 2 || changed / han.length >= 0.25 ? toSimplified(line) : line;
  }).join('\n');
}

const CJK = /[㐀-䶿一-鿿豈-﫿]/g;
const LATIN_WORD = /[A-Za-z]{2,}/g;

// Above this share of CJK characters changed by t2s, the text is Traditional.
// Simplified text scores ~0–1% (a few chars OpenCC normalises); Traditional
// usually 15–35%.
const TRADITIONAL_RATIO = 0.05;
// Share of cues that must carry both scripts for a file to count as bilingual.
const BILINGUAL_RATIO = 0.4;
// Real Chinese text is ~50% made of the most common characters; text that is
// really another language decoded as GBK/Big5 (e.g. mislabeled Arabic) is ~1%.
const MIN_COMMON_SHARE = 0.15;
// Japanese uses Chinese characters too, but about half its text is kana. In
// 1,090 cached Chinese files kana was at most 0.04% (a stray "の").
// Letters only: Chinese files write ・ in foreign names, which says nothing.
const KANA = /[ぁ-ゖァ-ヺ]/g;
const MAX_KANA_SHARE = 0.05;
// Kana letters only: the dot ・ and the long mark ー turn up in Chinese too.
const KANA_LETTER = /[ぁ-ゖァ-ヺ]/;
// Latin letters are not yet English. The share of words that are common
// English ones: 0.44 to 0.53 in six real English and Chinese+English files,
// 0.004 in a Vietnamese one, at most 0.10 in sample sentences of ten other
// languages. Words common elsewhere too ("me", "in", "is", "no") are left out.
const MIN_COMMON_ENGLISH = 0.25;
const COMMON_ENGLISH = new Set(
  ('the you to and it that this what have not for your my with know be just are don can but he she they him her them his ' +
    'was get got here there now out all if will would how why who when about want think see look come go like right yes yeah ' +
    'okay well one good time make say tell need let gonna then back did does didn ll re ve from been has had were our us ' +
    'some something really going take could should their people we of').split(' '),
);

function englishShare(text) {
  const words = text.toLowerCase().normalize('NFC').match(/\p{Script=Latin}{2,}/gu) || [];
  return words.length ? words.filter((w) => COMMON_ENGLISH.has(w)).length / words.length : 0;
}

function commonShare(cues) {
  let cjk = 0;
  let common = 0;
  for (const c of cues) {
    for (const ch of c.text.match(CJK) || []) {
      cjk++;
      if (COMMON.has(ch)) common++;
    }
  }
  return cjk ? common / cjk : 0;
}

export function scriptOf(text) {
  const cjk = text.match(CJK) || [];
  if (cjk.length < 20) return { script: null, t2sRatio: 0, cjkChars: cjk.length };
  const sample = cjk.join('');
  const converted = t2s(sample);
  let changed = 0;
  for (let i = 0; i < sample.length; i++) if (sample[i] !== converted[i]) changed++;
  const t2sRatio = changed / sample.length;
  return {
    script: t2sRatio > TRADITIONAL_RATIO ? 'traditional' : 'simplified',
    t2sRatio,
    cjkChars: cjk.length,
  };
}

function cueLangs(text) {
  const cjk = (text.match(CJK) || []).length;
  const latin = (text.match(LATIN_WORD) || []).length;
  return { zh: cjk >= 2, en: latin >= 2 };
}

export const hasBoth = (text) => {
  const l = cueLangs(text);
  return l.zh && l.en;
};

// A Chinese file with Japanese under it (简日双语): most cues have a Chinese
// line without kana. The cues with the kana lines left out, else null.
function withoutJapanese(cues) {
  const lines = cues.map((c) => c.text.split('\n').filter((l) => !KANA_LETTER.test(l)));
  const chinese = lines.filter((ls) => ls.some((l) => cueLangs(l).zh)).length;
  if (chinese <= cues.length / 2) return null;
  return cues.map((c, i) => ({ ...c, text: lines[i].join('\n') })).filter((c) => c.text.trim());
}

// Classify a cue list by content: 'bilingual' | 'zh' | 'en' | 'other'.
// For Chinese with Japanese under it, `cues` itself loses the Japanese lines,
// so that what is merged and served is what was classified.
export function classify(cues) {
  let zh = 0;
  let en = 0;
  let both = 0;
  for (const c of cues) {
    const l = cueLangs(c.text);
    if (l.zh) zh++;
    if (l.en) en++;
    if (l.zh && l.en) both++;
  }
  const n = cues.length || 1;
  const all = cues.map((c) => c.text).join('\n');
  const kana = (all.match(KANA) || []).length;
  const han = (all.match(CJK) || []).length;
  const stats = { zhCues: zh / n, enCues: en / n, bothCues: both / n, commonShare: commonShare(cues), kanaShare: kana / (kana + han || 1), englishShare: englishShare(all) };
  if (stats.kanaShare > MAX_KANA_SHARE) {
    const rest = withoutJapanese(cues);
    const again = rest && classify(rest);
    if (again?.lang !== 'zh' && again?.lang !== 'bilingual') return { lang: 'other', garbled: false, ...stats };
    cues.length = 0;
    for (const c of rest) cues.push(c);
    return again;
  }
  const realChinese = stats.commonShare >= MIN_COMMON_SHARE;
  const english = stats.englishShare >= MIN_COMMON_ENGLISH;
  let lang = 'other';
  if (realChinese && english && stats.bothCues >= BILINGUAL_RATIO) lang = 'bilingual';
  else if (realChinese && stats.zhCues >= 0.3) lang = 'zh';
  else if (english && stats.enCues >= 0.5 && stats.zhCues < 0.3) lang = 'en';
  return { lang, garbled: !realChinese && stats.zhCues >= 0.3, ...stats };
}

const MT_PATTERNS = [
  /\bAI[\s-]*(translat|generat|subtit)/i,
  /\bmachine[\s-]*translat/i,
  /\b(google|deepl|bing|chatgpt|gpt-?\d|whisper)\b[\s\S]{0,20}(translat|翻译|翻譯)/i,
  /\bauto[\s-]*(translat|generat)/i,
  /机翻|機翻|机器翻译|機器翻譯|AI\s*翻译|AI\s*翻譯|人工智能翻译|自动翻译|自動翻譯|谷歌翻译|谷歌翻譯/,
];

// "非机翻", "not machine translated": the word just before turns it round.
const DENIAL = /(非|不是|拒绝|拒絕|无|無|\b(?:not|no|non))[\s-]*$/i;

// Look for MT/AI markers in provider metadata and in the first/last cues
// (where credits usually live).
export function machineTranslationMarker(metaText, cues) {
  const edge = [...cues.slice(0, 8), ...cues.slice(-8)].map((c) => c.text).join('\n');
  for (const src of [metaText || '', edge]) {
    for (const re of MT_PATTERNS) {
      for (const m of src.matchAll(new RegExp(re.source, `${re.flags}g`))) {
        if (!DENIAL.test(src.slice(0, m.index))) return m[0];
      }
    }
  }
  return null;
}

// Pull Chinese and English parts out of a cue's text (for bilingual files).
export function splitLangs(text) {
  const zh = [];
  const en = [];
  for (const line of text.split('\n')) {
    const l = cueLangs(line);
    // "找Tom。": one Chinese character beside a name is a Chinese line too.
    if (l.zh || (!l.en && /[㐀-䶿一-鿿]/.test(line))) zh.push(line);
    else if (/[A-Za-z]/.test(line)) en.push(line);
    else zh.push(line);
  }
  return { zh: zh.join(' '), en: en.join(' ') };
}
