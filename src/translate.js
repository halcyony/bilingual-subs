import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import * as OpenCC from 'opencc-js';
import { config } from './config.js';
import { getJson } from './http.js';
import { cached } from './cache.js';
import { safeShow, loadTerms, saveTerms, withSaved } from './glossary.js';

// Machine translation of an English subtitle into Simplified Chinese, for
// titles with no Chinese subtitle anywhere, and of a Chinese subtitle into
// English (v0.17), for dramas with no fitting English. DeepL is tried first;
// when its allowance is used up, or it fails, Claude Haiku takes over.
// Each translation is cached by the source file's content, so a title is
// only translated once. The two directions share the batching, the checks,
// the retries and the monthly limit; what differs is in EN_ZH and ZH_EN.

const oneLine = (t) => String(t).split('\n').map((s) => s.trim()).filter(Boolean).join(' ');
// Sound tags like "[door slams]" or "(laughs)" are left out of what is sent.
const speech = (t) => oneLine(t).replace(/[[(][^\])]*[\])]/g, ' ').replace(/\s+/g, ' ').trim();
// The same for a Chinese line, which also has full-width brackets. A line with
// no letter or digit left (only a music note or dots) is nothing to translate.
const chineseSpeech = (t) => {
  const line = speech(t).replace(/（[^（）]*）/g, ' ').replace(/\s+/g, ' ').trim();
  return /[\p{L}\p{N}]/u.test(line) ? line : '';
};

// A monthly limit of 0 means no translation at all, like having no key.
export const translationConfigured = () =>
  Boolean(config.translate.deeplKey || config.translate.anthropicKey) && config.translate.monthlyLimitUsd !== 0;

class QuotaError extends Error {}

// ---- Monthly spend --------------------------------------------------------
// What translation cost this calendar month (server time), in logs/spend.json:
// { month: "2026-12", usd, translations }. A new month starts at 0. Counted
// from the usage each API answer reports, as it comes in, so a translation
// that fails half way still counts what it cost.

export const LIMIT_REACHED = 'monthly translation limit reached';

const spendFile = () => path.join(config.logsDir, 'spend.json');
const monthOf = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

async function readSpend({ strict = false } = {}) {
  const month = monthOf();
  try {
    const s = JSON.parse(await readFile(spendFile(), 'utf8'));
    if (strict && (typeof s?.month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(s.month) ||
        !Number.isFinite(s.usd) || s.usd < 0 || !Number.isInteger(s.translations) || s.translations < 0)) {
      throw new Error('invalid spend figures');
    }
    if (s.month === month && Number.isFinite(s.usd)) return { month, usd: s.usd, translations: s.translations || 0 };
  } catch (err) {
    if (strict && err.code !== 'ENOENT') throw err;
    // No file yet. Translation accounting also keeps its existing read fallback.
  }
  return { month, usd: 0, translations: 0 };
}

// Changes are written one after another, through a temp file.
let spendQueue = Promise.resolve();
function changeSpend(fn) {
  const done = spendQueue.then(async () => {
    const s = await readSpend();
    fn(s);
    await mkdir(config.logsDir, { recursive: true });
    const tmp = `${spendFile()}.tmp`;
    await writeFile(tmp, JSON.stringify(s));
    await rename(tmp, spendFile());
    return s;
  });
  spendQueue = done.catch(() => {});
  return done;
}

/** This month's translation spend: { month, usd, translations }. */
export async function monthSpend(options) {
  await spendQueue;
  return readSpend(options);
}

// Daily stats and weekly reports share the same snapshot and error handling.
export async function spendForReport(log) {
  try {
    return { ...await monthSpend({ strict: true }), limitUsd: config.translate.monthlyLimitUsd };
  } catch (err) {
    const reason = err.code || (err instanceof SyntaxError ? 'invalid JSON' : err.message);
    log(`translation spend read failed: ${reason}`);
    return undefined;
  }
}

export function formatSpend({ month, usd, limitUsd, translations }) {
  const prefix = `${month} translation: `;
  if (limitUsd === 0) return `${prefix}translation off`;
  const limit = limitUsd == null ? ', no limit' : ` of ${limitUsd.toFixed(2)}`;
  return `${prefix}US$${usd.toFixed(2)}${limit}, ${translations} translations`;
}

export const addSpend = (usd) => (usd > 0 ? changeSpend((s) => { s.usd += usd; }) : Promise.resolve());

const claudePrice = () => config.translate.claudePrices[config.translate.claudeModel] ?? config.translate.claudePrices.other;
export const claudeCost = (usage = {}) => {
  const p = claudePrice();
  const input = (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0);
  return (input * p.input + (usage.output_tokens || 0) * p.output) / 1e6;
};
const deeplFree = () => config.translate.deeplKey.endsWith(':fx');
const deeplCost = (chars) => (deeplFree() ? 0 : (chars * config.translate.deeplUsdPerMillionChars) / 1e6);

// Rough cost of translating these lines, to check before starting. Claude:
// the show notes request (the whole English, about 3.5 characters a token,
// and about 6,000 tokens of answer with Haiku's thinking; for Chinese input,
// about 1.2 tokens a character, on the high side and not measured), then the
// chunks: the English again plus the numbering of each line, the system prompt and
// notes per 120-line request, and about 65 tokens of answer a line (Haiku 5.5
// thinks on most chunks: 18 Again S01E03, 925 cues, came back as 62,070
// output tokens with notes, v0.9-M14). Chinese to English uses the same
// figure for the answer: as many lines, and no longer ones. The dearer engine
// counts, as DeepL can hand over to Claude.
function estimateCost(lines, dir) {
  const chars = lines.reduce((n, l) => n + l.length, 0);
  const costs = [];
  if (config.translate.deeplKey) costs.push(deeplCost(chars));
  if (config.translate.anthropicKey) {
    const p = claudePrice();
    const notesIn = dir.tokens(chars) + lines.length + 300;
    const notesOut = 6000;
    const chunksIn = dir.tokens(chars) + lines.length * 15 + Math.ceil(lines.length / CHUNK) * 1000;
    costs.push(((notesIn + chunksIn) * p.input + (notesOut + lines.length * 65) * p.output) / 1e6);
  }
  return Math.max(0, ...costs);
}

async function checkLimit(lines, dir) {
  const limit = config.translate.monthlyLimitUsd;
  if (limit == null) return;
  const spent = (await monthSpend()).usd;
  const next = estimateCost(lines, dir);
  if (limit > 0 && spent + next <= limit) return;
  const e = new Error(`${LIMIT_REACHED}: US$${spent.toFixed(4)} of US$${limit} spent this month, this one about US$${next.toFixed(4)}`);
  e.code = 'TRANSLATE_LIMIT';
  throw e;
}

// ---- DeepL ----------------------------------------------------------------

const deeplBase = () => (config.translate.deeplKey.endsWith(':fx') ? 'https://api-free.deepl.com' : 'https://api.deepl.com');
const deeplHeaders = () => ({ Authorization: `DeepL-Auth-Key ${config.translate.deeplKey}`, 'Content-Type': 'application/json' });
const DEEPL_BATCH = 50; // DeepL takes at most 50 texts per request

// Each text goes with a numbered tag that DeepL hands back untouched, so an
// answer that came back short or in another order is caught, never shifted.
const xmlEscape = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const xmlUnescape = (t) =>
  t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const tagged = (line, n) => `<x n="${n}"/>${xmlEscape(line || ' ')}`;
const TAG = /<x n="(\d+)"\s*\/>/g;
function untag(text, n) {
  const tags = [...String(text).matchAll(TAG)];
  if (tags.length !== 1 || Number(tags[0][1]) !== n) return null;
  return xmlUnescape(String(text).replace(TAG, '')).trim();
}

async function deepl(lines, dir) {
  // Check the allowance first, so a translation isn't left half done.
  const need = lines.reduce((n, l) => n + l.length, 0);
  const usage = await getJson(`${deeplBase()}/v2/usage`, { headers: deeplHeaders() });
  const left = (usage.character_limit ?? Infinity) - (usage.character_count ?? 0);
  if (left < need) throw new QuotaError(`DeepL allowance left: ${left} characters, need ${need}`);
  const out = [];
  for (let i = 0; i < lines.length; i += DEEPL_BATCH) {
    const batch = lines.slice(i, i + DEEPL_BATCH);
    let res;
    try {
      res = await getJson(`${deeplBase()}/v2/translate`, {
        method: 'POST',
        headers: deeplHeaders(),
        body: JSON.stringify({ text: batch.map((l, k) => tagged(l, i + k)), source_lang: dir.deeplSource, target_lang: dir.deeplTarget, tag_handling: 'xml' }),
      });
    } catch (e) {
      if (e.status === 456) throw new QuotaError('DeepL allowance used up');
      throw e;
    }
    await addSpend(deeplCost(batch.reduce((n, l) => n + l.length, 0)));
    const got = (res.translations || []).map((t) => t.text);
    if (got.length !== batch.length) throw new Error(`DeepL returned ${got.length} lines for ${batch.length}`);
    const done = got.map((t, k) => untag(t, i + k));
    const bad = done.findIndex((t) => t === null);
    if (bad >= 0) throw new Error(`DeepL answer out of order at line ${i + bad + 1}`);
    out.push(...done.map((t, k) => (batch[k] ? t : '')));
  }
  return dir.checkDeepl ? dir.checkDeepl(lines, out) : out;
}

// ---- Claude ---------------------------------------------------------------

const CHUNK = config.translate.chunkLines; // lines per request
const CONTEXT = 6; // earlier lines shown for context, not translated again
const linesSchema = (start, dst) => ({
  type: 'object',
  properties: {
    lines: {
      type: 'array',
      items: {
        type: 'object',
        properties: { i: { type: 'integer' }, [start]: { type: 'string' }, [dst]: { type: 'string' } },
        required: ['i', start, dst],
        additionalProperties: false,
      },
    },
  },
  required: ['lines'],
  additionalProperties: false,
});

let client = null;
export const anthropic = () =>
  (client ??= new Anthropic({
    apiKey: config.translate.anthropicKey,
    maxRetries: 2,
    // Through the global fetch, so the tests' stub sees these calls too.
    fetch: (...args) => globalThis.fetch(...args),
  }));

const system = (title, notes) =>
  [
    `You translate English film and TV subtitles into Simplified Chinese${title ? ` for "${title}"` : ''}.`,
    'Write natural, spoken Mandarin as a professional subtitler would: short, idiomatic, matching each speaker\'s tone.',
    'Translate every numbered line on its own, one Chinese line per English line, keeping the same numbers. Never merge, split or skip lines.',
    'A sentence often runs over two or more lines. Then translate only the words on each line, even if that leaves a fragment; never move words to the line before or after.',
    'With each line return en_start: the first three words of that English line, copied exactly.',
    'Keep names as commonly rendered in Chinese, or as is if there is no usual Chinese form. Use Chinese punctuation.',
    'Lines marked as context are only there for meaning; do not return them.',
    ...(notes ? ['', 'Notes on the whole episode, written before translating it:', notes] : []),
  ].join('\n');

// How names are written in English. With the language spoken known (`spoken`),
// the prompts say which; without it they are as they always were.
const NAMES = {
  cantonese: {
    system: "This is a Hong Kong drama. Names take their usual Hong Kong (Cantonese) spelling, or the character's known English name, the same way every time.",
    notes: "this is a Hong Kong drama: names take their usual Hong Kong (Cantonese) spelling, or the character's known English name",
  },
  mandarin: {
    system: 'Write names in pinyin, the same way every time.',
    notes: 'names in pinyin',
  },
  unknown: {
    system: 'Write names in Latin letters (pinyin or Cantonese romanization), the same way every time.',
    notes: 'names in pinyin or Cantonese romanization',
  },
};

const englishSystem = (title, notes, names = NAMES.unknown) =>
  [
    `You translate Chinese film and TV subtitles into English${title ? ` for "${title}"` : ''}.`,
    'The input is written Chinese, Simplified or Traditional, for Cantonese or Mandarin dialogue.',
    'Write natural, short, spoken English as a professional subtitler would, matching each speaker\'s tone.',
    'Translate every numbered line on its own, one English line per Chinese line, keeping the same numbers. Never merge, split or skip lines.',
    'A sentence often runs over two or more lines. Then translate only the words on each line, even if that leaves a fragment; never move words to the line before or after.',
    'With each line return zh_start: the first four characters of that Chinese line, copied exactly.',
    `${names.system} Render titles and kinship terms so an English-speaking viewer understands them.`,
    'Leave no Chinese characters in the English. No notes, no explanations.',
    'Lines marked as context are only there for meaning; do not return them.',
    ...(notes ? ['', 'Notes on the whole episode, written before translating it:', notes] : []),
  ].join('\n');

// Lower-case words, so en_start can be compared with the line it names.
const words = (t) => String(t ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
// en_start must be the start of the English line (at least its first word).
function startsLine(enStart, en) {
  const a = words(enStart);
  const b = words(en);
  if (!b.length) return true; // nothing to compare (punctuation only)
  if (!a.length || a.length > b.length) return a.join(' ') === b.join(' ');
  return a.every((w, k) => w === b[k]);
}

// Chinese has no words to split on: its letters and digits are compared, in
// Simplified, as the model may copy a Traditional start in Simplified.
const simplified = OpenCC.Converter({ from: 'tw', to: 'cn' });
const characters = (t) => simplified(String(t ?? '')).toLowerCase().match(/[\p{L}\p{N}]/gu) ?? [];
// zh_start must be the start of the Chinese line (at least two characters).
function startsChineseLine(zhStart, zh) {
  const a = characters(zhStart);
  const b = characters(zh);
  if (!b.length) return true;
  if (a.length < Math.min(2, b.length) || a.length > b.length) return false;
  return a.every((c, k) => c === b[k]);
}

// An English line still in Chinese: any Han character in a line with no Latin
// letter, or more than a short name or sound (3 characters) in one with.
function leftInChinese(en) {
  const han = String(en).match(/\p{Script=Han}/gu)?.length ?? 0;
  return han > 0 && (han > 3 || !/\p{Script=Latin}/u.test(en));
}

/**
 * Check an answer against the lines asked for. Returns { out, bad }: out holds
 * the translation per line and bad says why the answer can't be trusted (null
 * when it can). An answer is misnumbered when a number is out of range or out
 * of order, an en_start (zh_start) doesn't start its line, or any line is left
 * out. Left-out lines matter even at the end: when the model merges sentences
 * that run over several cues and splits them again, its translation drifts
 * ahead of the numbers and the last numbers of the chunk come back empty
 * (Hell's Kitchen S21E01). Such drift can start anywhere before the gap, so a
 * misnumbered answer is not used at all: every line of it is null. Lines that
 * are numbered right but not translated (dir.refused) alone are null.
 */
function checkLines(items, answer, dir) {
  const { src, dst, startKey } = dir;
  const blank = () => items.map((it) => (it[src] ? null : ''));
  const out = blank();
  const from = items[0]?.i ?? 0;
  const fail = (bad) => ({ out: blank(), bad });
  let last = -1;
  for (const a of Array.isArray(answer) ? answer : []) {
    const p = Number.isInteger(a?.i) ? a.i - from : -1;
    if (p < 0 || p >= items.length || p <= last) return fail(`line ${a?.i} out of order`);
    if (items[p][src]) {
      if (!dir.startsLine(a[startKey], items[p][src])) return fail(`line ${a.i + 1} answered for "${a[startKey]}"`);
      if (typeof a[dst] === 'string') out[p] = dir.tidy(a[dst]);
    }
    last = p;
  }
  const left = items.filter((it, p) => out[p] === null);
  if (left.length) return fail(`${left.length} line(s) left out, from line ${left[0].i + 1}`);
  const refused = items.filter((it, p) => it[src] && dir.refused?.(out[p]));
  if (refused.length) {
    for (const it of refused) out[it.i - from] = null;
    return { out, bad: `${refused.length} line(s) not translated, from line ${refused[0].i + 1}` };
  }
  return { out, bad: null };
}

/** checkLines for an English to Chinese answer. */
export const checkAnswer = (items, answer) => checkLines(items, answer, EN_ZH);

// One chunk: asked again once if the answer looks misnumbered, then in two
// halves. An answer that stopped at MAX_TOKENS goes straight to the halves
// (the same request would run out of room again). A half that still fails is
// left without Chinese.
async function claudeChunk(lines, from, title, notes, log, dir) {
  const count = Math.min(CHUNK, lines.length - from);
  const span = (f, n) => `lines ${f + 1}-${f + n}`;
  let r = await askClaude(lines, from, count, title, notes, dir);
  if (!r.bad) return r.out;
  if (!r.capped) {
    log(`  translation ${span(from, count)}: ${r.bad}; asking again`);
    r = await askClaude(lines, from, count, title, notes, dir);
    if (!r.bad) return r.out;
  }
  log(`  translation ${span(from, count)}: ${r.bad}${r.capped ? '' : ' again'}; asking in halves`);
  const half = Math.ceil(count / 2);
  const out = [];
  for (const [f, n] of [[from, half], [from + half, count - half]]) {
    if (n <= 0) continue;
    const h = await askClaude(lines, f, n, title, notes, dir);
    if (h.bad) log(`  translation ${span(f, n)}: ${h.bad}; its ${h.out.filter((l) => l === null).length} line(s) left without ${dir.language}`);
    out.push(...h.out);
  }
  return out;
}

// Haiku 5.5 thinks on its own even at effort low, and a 120-line chunk it
// thinks about needs 7,700 to 10,500 output tokens (v0.9-M14), so 8,000 was
// too few. Without thinking a chunk needs 4,300 to 5,500.
// Kept in proportion for smaller chunks.
const MAX_TOKENS = Math.max(4000, Math.round((16000 * CHUNK) / 120));

async function askClaude(lines, from, count, title, notes, dir) {
  const before = lines.slice(Math.max(0, from - CONTEXT), from).map((l) => `(context) ${l}`);
  const items = lines.slice(from, from + count).map((l, k) => ({ i: from + k, [dir.src]: l }));
  const res = await anthropic().messages.create({
    model: config.translate.claudeModel,
    max_tokens: MAX_TOKENS,
    system: dir.system(title, notes),
    output_config: { effort: 'low', format: { type: 'json_schema', schema: dir.schema } },
    messages: [{ role: 'user', content: `${before.length ? `${before.join('\n')}\n\n` : ''}Translate:\n${JSON.stringify(items)}` }],
  });
  await addSpend(claudeCost(res.usage));
  if (res.stop_reason === 'max_tokens') {
    return { out: items.map((it) => (it[dir.src] ? null : '')), bad: `stopped at max_tokens (${MAX_TOKENS})`, capped: true };
  }
  if (res.stop_reason !== 'end_turn') throw new Error(`Claude stopped early (${res.stop_reason})`);
  const text = res.content.find((b) => b.type === 'text')?.text;
  return checkLines(items, JSON.parse(text).lines, dir);
}

// ---- Show notes -----------------------------------------------------------
// One request before the chunks reads the whole episode and writes a short
// summary and one fixed Chinese form for each name and recurring term. Every
// chunk gets these notes, so chunks translated in parallel name people alike
// (18 Again S01E03: Da Jung came out in 4 forms without notes, 1 with them,
// v0.9-M14). If the request fails, the chunks go without notes.

const notesSchema = (from, to) => ({
  type: 'object',
  properties: {
    summary: { type: 'string' },
    register: { type: 'string' },
    glossary: {
      type: 'array',
      items: {
        type: 'object',
        properties: { [from]: { type: 'string' }, [to]: { type: 'string' } },
        required: [from, to],
        additionalProperties: false,
      },
    },
  },
  required: ['summary', 'register', 'glossary'],
  additionalProperties: false,
});

const termLines = (terms, from, to) => terms.map((g) => `${g[from]} = ${g[to]}`);
const formsText = (terms, from, to, language) => [`Use these ${language} forms every time:`, ...termLines(terms, from, to)].join('\n');
const glossaryText = (notes, from, to, language) =>
  [
    `About this episode: ${notes.summary}`,
    `How people speak: ${notes.register}`,
    formsText(notes.glossary, from, to, language),
  ].join('\n');

/** The notes as the English to Chinese chunks get them, in their system prompt. */
export const notesText = (notes) => glossaryText(notes, 'en', 'zh', 'Chinese');

async function showNotes(lines, title, dir, saved) {
  const earlier = saved.length
    ? `\n\nAlready used in earlier episodes, keep these forms:\n${termLines(saved, dir.src, dir.dst).join('\n')}`
    : '';
  const res = await anthropic().messages.create({
    model: config.translate.claudeModel,
    max_tokens: MAX_TOKENS,
    system: dir.notesSystem,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: dir.notesSchema } },
    messages: [{ role: 'user', content: dir.notesPrompt(title, lines.filter(Boolean).join('\n')) + earlier }],
  });
  await addSpend(claudeCost(res.usage));
  if (res.stop_reason !== 'end_turn') throw new Error(`stopped early (${res.stop_reason})`);
  const notes = JSON.parse(res.content.find((b) => b.type === 'text')?.text);
  if (typeof notes?.summary !== 'string' || !Array.isArray(notes.glossary)) throw new Error('notes not in the asked form');
  return notes;
}

// ---- The two directions ----------------------------------------------------

const EN_ZH = {
  language: 'Chinese',
  src: 'en',
  dst: 'zh',
  startKey: 'en_start',
  startsLine,
  tidy: (t) => t,
  tokens: (chars) => chars / 3.5,
  deeplSource: 'EN',
  deeplTarget: 'ZH-HANS',
  system,
  schema: linesSchema('en_start', 'zh'),
  notesSystem: 'You prepare notes for a subtitle translator who will translate an English TV episode or film into Simplified Chinese in separate chunks.',
  notesSchema: notesSchema('en', 'zh'),
  notesPrompt: (title, text) =>
    `${title ? `Title: "${title}". ` : ''}The full English subtitle follows, one cue per line.\n\n${text}\n\n` +
    'Write: summary (3 sentences: setting, who is who); register (one sentence: how people speak, e.g. formal, slang, honorifics); ' +
    'glossary: every recurring personal name, place, team, dish or technical term, with the one Chinese form to use (names as usually rendered in Chinese media, or a standard transliteration). At most 40 entries.',
  notesText,
};

const chineseNotesPrompt = (title, text, names = NAMES.unknown) =>
  `${title ? `Title: "${title}". ` : ''}The full Chinese subtitle follows, one cue per line. It is written Chinese for Cantonese or Mandarin dialogue.\n\n${text}\n\n` +
  'Write, in English: summary (3 sentences: setting, who is who); register (one sentence: how people speak, e.g. formal, slang, forms of address); ' +
  `glossary: every recurring personal name, nickname, form of address, place or special term, with the one English form to use (${names.notes}). At most 40 entries.`;

const ZH_EN = {
  language: 'English',
  src: 'zh',
  dst: 'en',
  startKey: 'zh_start',
  startsLine: startsChineseLine,
  // An empty answer for a line that has words counts as left out.
  tidy: (t) => oneLine(t) || null,
  refused: leftInChinese,
  // More than 5% of DeepL's lines empty or still Chinese: it counts as failed.
  checkDeepl: (source, out) => {
    const done = out.map((t, k) => (!source[k] || (t && !leftInChinese(t)) ? t : null));
    const missing = done.filter((t) => t === null).length;
    if (missing > source.length * 0.05) throw new Error(`DeepL left ${missing} of ${source.length} lines untranslated`);
    return done.map((t) => t ?? '');
  },
  tokens: (chars) => chars * 1.2,
  deeplSource: 'ZH',
  deeplTarget: 'EN-US',
  system: englishSystem,
  schema: linesSchema('zh_start', 'en'),
  notesSystem: 'You prepare notes for a subtitle translator who will translate the Chinese subtitle of a TV episode or film into English in separate chunks.',
  notesSchema: notesSchema('zh', 'en'),
  notesPrompt: chineseNotesPrompt,
  notesText: (notes) => glossaryText(notes, 'zh', 'en', 'English'),
};

// Chinese to English when the language spoken is known.
const spokenDirection = (spoken) => {
  if (spoken !== 'cantonese' && spoken !== 'mandarin') return ZH_EN;
  return {
    ...ZH_EN,
    system: (title, notes) => englishSystem(title, notes, NAMES[spoken]),
    notesPrompt: (title, text) => chineseNotesPrompt(title, text, NAMES[spoken]),
  };
};

// Chunks translated at once. Each request reserves MAX_TOKENS against the
// output-token rate limit (80K a minute on a new account): 5 x 16,000 stays
// under it. At 8 x 16,000, 8 requests came back refused and needed the SDK's
// retries (18 Again S01E03, v0.9-M14).
// Smaller chunks reserve less each, so more of them run at once.
const PARALLEL = Math.max(1, Math.floor(80000 / MAX_TOKENS));

async function claude(lines, title, log, dir, show) {
  const terms = async () => (show ? loadTerms(show, dir.src, dir.dst, log) : []);
  let notes = null;
  try {
    notes = await showNotes(lines, title, dir, await terms());
    log(`  translation notes: ${notes.glossary.length} names (${config.translate.claudeModel})`);
  } catch (e) {
    log(`  translation notes failed: ${e.message}; translating without notes`);
  }
  let text = notes ? dir.notesText(notes) : null;
  // Read again: another episode may have saved terms while the notes were written.
  const saved = await terms();
  if (saved.length) {
    const { fixed, sent } = withSaved(notes?.glossary ?? [], saved, lines, dir.src, dir.dst);
    if (notes) {
      text = dir.notesText({ ...notes, glossary: sent });
      notes = { ...notes, glossary: fixed }; // kept with the translation
    } else if (sent.length) {
      text = formsText(sent, dir.src, dir.dst, dir.language);
    }
  }
  const starts = [];
  for (let from = 0; from < lines.length; from += CHUNK) starts.push(from);
  const parts = new Array(starts.length);
  const rateLimited = [];
  // Several chunks at a time: they only share the source lines, not each other's output.
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(PARALLEL, starts.length) }, async () => {
      while (next < starts.length) {
        const k = next++;
        try {
          parts[k] = await claudeChunk(lines, starts[k], title, text, log, dir);
        } catch (e) {
          if (e.status !== 429) throw e;
          rateLimited.push(k);
        }
      }
    }),
  );
  // Told to slow down: the chunks that were refused go one at a time.
  for (const k of rateLimited.sort((a, b) => a - b)) parts[k] = await claudeChunk(lines, starts[k], title, text, log, dir);
  const out = parts.flat();
  const missing = out.filter((l) => l === null).length;
  if (missing > lines.length * 0.05) throw new Error(`Claude left ${missing} of ${lines.length} lines untranslated`);
  return { lines: out.map((l) => l ?? ''), notes };
}

// ---- Both -----------------------------------------------------------------

async function translateLines(lines, title, log, dir, show) {
  if (config.translate.deeplKey) {
    try {
      return { engine: 'DeepL', lines: await deepl(lines, dir) };
    } catch (e) {
      if (!config.translate.anthropicKey) throw e;
      log(`  DeepL ${e instanceof QuotaError ? 'allowance' : 'failed'}: ${e.message}; using ${config.translate.claudeModel}`);
    }
  }
  // The notes are kept with the translation, so a cached one never pays for them again.
  const { lines: done, notes } = await claude(lines, title, log, dir, show);
  return { engine: config.translate.claudeModel, lines: done, notes };
}

// From the disk cache, or translated (within the limit) and cached.
async function translateCached(key, file, lines, title, log, dir, show) {
  const { files, hit } = await cached(key, async () => {
    // A cached translation costs nothing, so the limit is only checked here.
    await checkLimit(lines, dir);
    const t = await translateLines(lines, title, log, dir, show);
    const s = await changeSpend((sp) => { sp.translations++; }).catch(() => null);
    if (s) log(`  translation spend this month: US$${s.usd.toFixed(4)} (${s.translations} translation(s))`);
    return [{ name: file, data: Buffer.from(JSON.stringify(t)) }];
  });
  const t = JSON.parse(files[0].data.toString('utf8'));
  if (hit) log(`  cached translation (${t.engine})`);
  // The show keeps this episode's terms, from a cached translation too.
  if (show && Array.isArray(t.notes?.glossary)) await saveTerms(show, dir.src, dir.dst, { glossary: t.notes.glossary, lines, log });
  return t;
}

/**
 * Translate an English subtitle's cues. Returns { engine, lines, notes } with
 * one Chinese line per cue ('' where there was nothing to translate); notes
 * are Claude's show notes (null for DeepL, when they failed, or in a
 * translation cached before v0.9-M15).
 *
 * `show` (an id such as "tt0081846") keeps names and terms the same across its
 * episodes (src/glossary.js). `spoken` changes nothing in this direction.
 */
export async function translateCues(reference, { title = null, log = console.log, show = null } = {}) {
  const lines = reference.cues.map((c) => speech(c.text));
  return translateCached(`translate:zh-hans:v2:${reference.hash}`, 'zh.json', lines, title, log, EN_ZH, safeShow(show));
}

/**
 * Translate Chinese cues ([{ start, end, text }]) into English. Returns
 * { lines, engine } with one English line per cue ('' where there was nothing
 * to translate, or a line could not be translated). Throws code
 * TRANSLATE_LIMIT over the monthly limit, which both directions share. With
 * nothing to translate at all, nothing is asked and engine is null.
 *
 * `show` as for translateCues. `spoken` ('cantonese', 'mandarin' or null) says
 * how names are written.
 */
export async function translateChineseCues(cues, { title = null, log = console.log, show = null, spoken = null } = {}) {
  const lines = cues.map((c) => chineseSpeech(c.text));
  if (!lines.some(Boolean)) return { lines, engine: null };
  const hash = createHash('sha1').update(JSON.stringify(lines)).digest('hex');
  const t = await translateCached(`translate:en:v1:${hash}`, 'en.json', lines, title, log, spokenDirection(spoken), safeShow(show));
  return { lines: t.lines, engine: t.engine };
}
