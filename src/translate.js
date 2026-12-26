import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import * as OpenCC from 'opencc-js';
import { config } from './config.js';
import { getJson } from './http.js';
import { cached } from './cache.js';
import { safeShow, loadTerms, saveTerms, withSaved, usableTerm } from './glossary.js';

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
// `written` runs once the change is in the file, before anything else reads it.
function changeSpend(fn, written) {
  const done = spendQueue.then(async () => {
    const s = await readSpend();
    fn(s);
    await mkdir(config.logsDir, { recursive: true });
    const tmp = `${spendFile()}.tmp`;
    await writeFile(tmp, JSON.stringify(s));
    await rename(tmp, spendFile());
    written?.();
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

export const addSpend = (usd, written) => (usd > 0 ? changeSpend((s) => { s.usd += usd; }, written) : Promise.resolve());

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
// figure for the answer: as many lines, and no longer ones. Claude is counted
// for what it would really send: `jobs` ([from, count] per request), and the
// notes unless they are kept from an earlier try (`withNotes`). DeepL takes
// the whole title. The dearer engine counts, as DeepL can hand over to Claude.
function estimateCost(lines, dir, jobs, withNotes) {
  const length = (some) => some.reduce((n, l) => n + l.length, 0);
  const chars = length(lines);
  const sent = jobs.flatMap(([from, count]) => lines.slice(from, from + count));
  let claude = 0;
  const costs = [];
  if (config.translate.deeplKey) costs.push(deeplCost(chars));
  if (config.translate.anthropicKey) {
    const p = claudePrice();
    const notesIn = withNotes ? dir.tokens(chars) + lines.length + 300 : 0;
    const notesOut = withNotes ? 6000 : 0;
    const chunksIn = dir.tokens(length(sent)) + sent.length * 15 + jobs.length * 1000;
    claude = ((notesIn + chunksIn) * p.input + (notesOut + sent.length * 65) * p.output) / 1e6;
    costs.push(claude);
  }
  return { claude, total: Math.max(0, ...costs) };
}

// The estimates of the translations running now: their cost is not all in the
// spend file yet, so two titles at once can't pass the limit together. Each is
// lowered as its requests are paid, so what is spent is not counted twice.
const running = new Set();

// Throws over the limit. Otherwise the estimate is held until release() is
// called; paid(usd) takes off what is now in the spend file, and toClaude()
// holds Claude's whole estimate again after DeepL gave up part way.
// `claudeOnly`: DeepL is not asked, so its price does not count (signs).
async function checkLimit(lines, dir, jobs, withNotes, claudeOnly = false) {
  const limit = config.translate.monthlyLimitUsd;
  const estimate = estimateCost(lines, dir, jobs, withNotes);
  if (claudeOnly) {
    // A sign can be a whole letter: its answer grows with its length, on top of
    // the 65 tokens a line of dialogue takes. On the high side.
    const more = Math.min(2 * dir.tokens(lines.reduce((n, l) => n + l.length, 0)), SIGN_MAX_TOKENS);
    estimate.claude += (more * claudePrice().output) / 1e6;
    estimate.total = estimate.claude;
  }
  const next = { usd: estimate.total };
  const hold = (spent) => {
    const others = [...running].reduce((n, r) => n + r.usd, 0);
    if (limit == null || (limit > 0 && spent + others + next.usd <= limit)) {
      running.add(next);
      return {
        paid: (usd) => { next.usd = Math.max(0, next.usd - usd); },
        // Async: DeepL's spend is in the file now, so Claude's estimate is checked again.
        toClaude: () => {
          const again = spendQueue.then(async () => {
            const spentNow = (await readSpend()).usd;
            const rest = [...running].filter((r) => r !== next).reduce((n, r) => n + r.usd, 0);
            if (limit != null && spentNow + rest + estimate.claude > limit) {
              const e = new Error(`${LIMIT_REACHED}: US$${spentNow.toFixed(4)} of US$${limit} spent this month, Claude would take about US$${estimate.claude.toFixed(4)} more`);
              e.code = 'TRANSLATE_LIMIT';
              throw e;
            }
            next.usd = estimate.claude;
          });
          spendQueue = again.catch(() => {});
          return again;
        },
        release: () => running.delete(next),
      };
    }
    const busy = others > 0 ? `, running translations about US$${others.toFixed(4)}` : '';
    const e = new Error(`${LIMIT_REACHED}: US$${spent.toFixed(4)} of US$${limit} spent this month${busy}, this one about US$${next.usd.toFixed(4)}`);
    e.code = 'TRANSLATE_LIMIT';
    throw e;
  };
  if (limit == null) return hold(0);
  // In the spend queue, so two checks can't miss each other, and no request is
  // written down and taken off its estimate between the read and the sum.
  const check = spendQueue.then(async () => hold((await readSpend()).usd));
  spendQueue = check.catch(() => {});
  return check;
}

// ---- DeepL ----------------------------------------------------------------

const deeplBase = () => (config.translate.deeplKey.endsWith(':fx') ? 'https://api-free.deepl.com' : 'https://api.deepl.com');
const deeplHeaders = () => ({ Authorization: `DeepL-Auth-Key ${config.translate.deeplKey}`, 'Content-Type': 'application/json' });
const DEEPL_BATCH = 50; // DeepL takes at most 50 texts per request

// Each text goes with a numbered tag that DeepL hands back untouched, so an
// answer that came back short or in another order is caught, never shifted.
const xmlEscape = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const ENTITIES = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
// Named and numeric entities, in one pass so "&amp;#39;" stays "&#39;".
const xmlUnescape = (t) =>
  t.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(lt|gt|quot|apos|amp));/g, (all, hex, dec, name) => {
    if (name) return ENTITIES[name];
    const code = parseInt(hex ?? dec, hex ? 16 : 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
const tagged = (line, n) => `<x n="${n}"/>${xmlEscape(line || ' ')}`;
const TAG = /<x n=(["'])(\d+)\1\s*\/>/g;
function untag(text, n) {
  const tags = [...String(text).matchAll(TAG)];
  if (tags.length !== 1 || Number(tags[0][2]) !== n) return null;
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
    const cost = deeplCost(batch.reduce((n, l) => n + l.length, 0));
    await addSpend(cost, () => dir.paid(cost));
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

// Lower-case words, so en_start can be compared with the line it names. In a
// subtitle read from a disc by OCR, l and I are mixed up ("officiaIs onIy"), and
// 0 and O; the model writes the words right when it copies them. So these count
// as the same letter.
const words = (t) => (String(t ?? '').replace(/\|/g, 'l').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
  .map((w) => w.replace(/[i1]/g, 'l').replace(/0/g, 'o'));
// The same word, or one of 4 letters or more with a single letter wrong, left
// out or added, or two swapped: a typo the model corrected.
function sameWord(a, b) {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const [ra, rb] = [a.slice(i), b.slice(i)];
  return ra.slice(1) === rb.slice(1) || ra.slice(1) === rb || ra === rb.slice(1)
    || (ra[0] === rb[1] && ra[1] === rb[0] && ra.slice(2) === rb.slice(2));
}
// en_start must be the start of the English line (at least its first word).
function startsLine(enStart, en) {
  const a = words(enStart);
  const b = words(en);
  if (!b.length) return true; // nothing to compare (punctuation only)
  if (!a.length || a.length > b.length) return a.join('') === b.join('');
  return a.every((w, k) => sameWord(w, b[k]));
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
  // The converter goes by word: 乾 in 乾隆 stays, alone it is 干. A start cut
  // inside such a word matches the line's own first characters converted alone.
  const alone = characters((String(zh ?? '').match(/[\p{L}\p{N}]/gu) ?? []).slice(0, a.length).join(''));
  return a.every((c, k) => c === b[k] || c === alone[k]);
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
      if (typeof a[dst] === 'string') out[p] = dir.tidy(a[dst], items[p][src]);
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

// The pause before a chunk whose request failed is asked again; longer when
// the service says it is overloaded. The tests shorten both.
export const RETRY_PAUSE = { ms: 2000, busyMs: 5000 };
const pauseAfter = (e) => new Promise((r) => setTimeout(r, e.status === 529 || e.status === 503 ? RETRY_PAUSE.busyMs : RETRY_PAUSE.ms));

// An error every chunk would get too: the key, the account, the model or the
// request itself (not one text refused by the content filter), or the spend
// could not be written down.
const hitsEveryChunk = (e) =>
  Boolean(e.spendNotSaved) || [401, 402, 403, 404].includes(e.status) || (e.status === 400 && !/content filter/i.test(e.message));

// askClaude, with a failed request (overloaded, a dropped connection, a
// refusal, broken JSON) coming back as a bad answer. 429 and errors that hit
// every chunk are thrown.
async function tryClaude(lines, from, count, title, notes, dir) {
  try {
    return await askClaude(lines, from, count, title, notes, dir);
  } catch (e) {
    if (e.status === 429 || hitsEveryChunk(e)) throw e;
    return { out: lines.slice(from, from + count).map((l) => (l ? null : '')), bad: e.message, error: e };
  }
}

// What one try at a title has so far. out: a translation per line (null: none).
// More than 5% of the lines that have text left untranslated fails a title.
// Cues with nothing to translate (music, sound descriptions) don't count.
const textLines = (lines) => lines.filter(Boolean).length;
const tooManyMissing = (missing, lines) => missing > textLines(lines) * 0.05;

// Once more than 5% of the lines with text are given up on, the title has failed and no
// new request is started.
function newRun(lines, saved) {
  const run = {
    out: lines.map((l, i) => saved[i] ?? (l ? null : '')),
    lost: new Set(),
    stopped: false,
    error: null, // an error that ends the title
    lastError: null, // the last failed request
    // Takes over an answer for the lines from `from`; `final` when its missing
    // lines are not asked for again. A line kept from an earlier try stays, also
    // when it was sent again between two missing ones.
    keep(from, answer, final = false) {
      answer.forEach((t, k) => {
        if (lines[from + k] && saved[from + k] !== undefined) return;
        if (t !== null) {
          run.out[from + k] = t;
          run.lost.delete(from + k);
        } else if (final) run.lost.add(from + k);
      });
      if (tooManyMissing(run.lost.size, lines)) run.stopped = true;
    },
  };
  return run;
}

// Missing lines fewer than this many lines apart are asked for in one request.
const JOIN_UNDER = 10;

// What to ask for of the `count` lines from `from`, as [from, count] stretches:
// all of them, unless some are already translated. Then only the missing lines,
// with near ones joined (never more than a chunk in one request).
function toAsk(lines, out, from, count) {
  const end = Math.min(from + count, lines.length);
  const whole = end - from <= CHUNK && !lines.slice(from, end).some((l, k) => l && out[from + k] !== null);
  if (whole) return [[from, end - from]];
  const stretches = [];
  for (let i = from; i < end; i++) {
    if (!lines[i] || out[i] !== null) continue;
    const s = stretches.at(-1);
    if (s && i - (s[0] + s[1] - 1) < JOIN_UNDER && i - s[0] < CHUNK) s[1] = i - s[0] + 1;
    else stretches.push([i, 1]);
  }
  return stretches;
}

// The requests of one try: every chunk, or, with lines kept from an earlier
// try (`saved`), the stretches of the whole title that are missing.
function jobsFor(lines, saved) {
  if (Object.keys(saved).length) return toAsk(lines, newRun(lines, saved).out, 0, lines.length);
  return Array.from({ length: Math.ceil(lines.length / CHUNK) }, (_, k) => [k * CHUNK, Math.min(CHUNK, lines.length - k * CHUNK)]);
}

// One chunk: asked again once if the answer looks misnumbered or the request
// failed (then after a pause), then in two halves. An answer that stopped at
// MAX_TOKENS goes straight to the halves (the same request would run out of
// room again). A half that still fails is left without a translation.
async function claudeChunk(lines, from, count, title, notes, log, dir, run) {
  if (run.stopped) return;
  const span = (f, n) => `lines ${f + 1}-${f + n}`;
  const ask = async (f, n) => {
    const r = await tryClaude(lines, f, n, title, notes, dir);
    if (r.error) run.lastError = r.error;
    return r;
  };
  let r = await ask(from, count);
  if (!r.bad) return run.keep(from, r.out);
  if (!r.capped) {
    if (run.stopped) return run.keep(from, r.out);
    log(`  translation ${span(from, count)}: ${r.bad}; asking again`);
    if (r.error) await pauseAfter(r.error);
    if (run.stopped) return run.keep(from, r.out);
    r = await ask(from, count);
    if (!r.bad) return run.keep(from, r.out);
  }
  if (run.stopped) return run.keep(from, r.out);
  if (count === 1 && !r.capped) {
    // Its half would be the same request a third time.
    log(`  translation ${span(from, 1)}: ${r.bad} again; left without ${dir.language}`);
    return run.keep(from, r.out, true);
  }
  log(`  translation ${span(from, count)}: ${r.bad}${r.capped ? '' : ' again'}; asking in halves`);
  const half = Math.ceil(count / 2);
  for (const [f, n] of [[from, half], [from + half, count - half]]) {
    if (n <= 0 || run.stopped) continue;
    const h = await ask(f, n);
    if (h.bad) log(`  translation ${span(f, n)}: ${h.bad}; its ${h.out.filter((l) => l === null).length} line(s) left without ${dir.language}`);
    run.keep(f, h.out, true);
  }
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
  try {
    const cost = claudeCost(res.usage);
    await addSpend(cost, () => dir.paid(cost));
  } catch (e) {
    e.spendNotSaved = true; // asking again would spend money nobody counts
    throw e;
  }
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
  const cost = claudeCost(res.usage);
  await addSpend(cost, () => dir.paid(cost));
  if (res.stop_reason !== 'end_turn') throw new Error(`stopped early (${res.stop_reason})`);
  const notes = JSON.parse(res.content.find((b) => b.type === 'text')?.text);
  if (typeof notes?.summary !== 'string' || !Array.isArray(notes.glossary)) throw new Error('notes not in the asked form');
  return notes;
}

// ---- A title that failed --------------------------------------------------
// The lines a try has translated are kept for the next one, with its show
// notes: translate-<hash>.part.json in the cache folder, one per title, chunk
// size and model. Written every SAVE_EVERY requests (so a restart pays for
// little twice), after the last one and when the title fails. Dropped once the
// title is saved, and after 7 days.
const SAVE_EVERY = 5;

const PART_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const PART_FILE = /^translate-[0-9a-f]{40}\.part\.json(\.tmp)?$/;
const sha1 = (t) => createHash('sha1').update(t).digest('hex');
const partFile = (key) =>
  path.join(config.cacheDir, `translate-${sha1(`${key}|${CHUNK}|${config.translate.claudeModel}`)}.part.json`);

async function dropOldParts() {
  for (const name of await readdir(config.cacheDir).catch(() => [])) {
    if (!PART_FILE.test(name)) continue;
    const file = path.join(config.cacheDir, name);
    const info = await stat(file).catch(() => null);
    if (info && Date.now() - info.mtimeMs > PART_MAX_AGE_MS) await rm(file, { force: true }).catch(() => {});
  }
}

// { lines: { <number>: translation }, notes } from an earlier try at these lines.
async function loadPart(key, lines) {
  const none = { lines: {}, notes: null };
  if (!config.cacheDir) return none;
  await dropOldParts();
  try {
    const p = JSON.parse(await readFile(partFile(key), 'utf8'));
    if (p.source !== sha1(JSON.stringify(lines))) return none;
    const kept = Object.entries(p.lines).filter(([i, t]) => lines[i] && typeof t === 'string');
    const notes = typeof p.notes?.summary === 'string' && Array.isArray(p.notes.glossary) ? p.notes : null;
    return { lines: Object.fromEntries(kept), notes };
  } catch {
    return none;
  }
}

async function savePart(key, lines, out, notes, log, say = true) {
  if (!config.cacheDir) return;
  const done = Object.fromEntries(out.map((t, i) => [i, t]).filter(([i, t]) => lines[i] && t !== null));
  const count = Object.keys(done).length;
  if (!count) return;
  try {
    await mkdir(config.cacheDir, { recursive: true });
    const file = partFile(key);
    await writeFile(`${file}.tmp`, JSON.stringify({ source: sha1(JSON.stringify(lines)), lines: done, notes }));
    await rename(`${file}.tmp`, file);
    if (say) log(`  translation: ${count} finished line(s) kept for the next try`);
  } catch (e) {
    log(`  translation: finished lines not kept: ${e.message}`);
  }
}

const dropPart = async (key) => {
  if (config.cacheDir) await rm(partFile(key), { force: true }).catch(() => {});
};

// ---- The two directions ----------------------------------------------------

const EN_ZH = {
  language: 'Chinese',
  src: 'en',
  dst: 'zh',
  startKey: 'en_start',
  startsLine,
  // An empty answer for a line that has words counts as left out.
  tidy: (t, source) => (t.trim() || !words(source).length ? t : null),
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
    if (tooManyMissing(missing, source)) throw new Error(`DeepL left ${missing} of ${textLines(source)} lines untranslated`);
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

async function claude(key, lines, title, log, dir, show, part) {
  const terms = async () => (show ? loadTerms(show, dir.src, dir.dst, log) : []);
  let notes = part.notes;
  const kept = Object.keys(part.lines).length;
  if (kept) log(`  translation: ${kept} line(s) kept from an earlier try`);
  if (!notes) {
    try {
      notes = await showNotes(lines, title, dir, await terms());
      log(`  translation notes: ${notes.glossary.length} names (${config.translate.claudeModel})`);
    } catch (e) {
      log(`  translation notes failed: ${e.message}; translating without notes`);
    }
  }
  if (notes) notes = { ...notes, glossary: notes.glossary.filter((g) => usableTerm(g, dir.src, dir.dst)) };
  const asWritten = notes; // kept with the finished lines
  let text = notes ? dir.notesText(notes) : null;
  // Read again: another episode may have saved terms while the notes were written.
  const saved = await terms();
  if (saved.length) {
    const { fixed, other, sent } = withSaved(notes?.glossary ?? [], saved, lines, dir.src, dir.dst);
    if (notes) {
      text = dir.notesText({ ...notes, glossary: sent });
      // Kept with the translation; `other` for saveTerms.
      notes = { ...notes, glossary: fixed, ...(other.length ? { other } : {}) };
    } else if (sent.length) {
      text = formsText(sent, dir.src, dir.dst, dir.language);
    }
  }
  const jobs = jobsFor(lines, part.lines);
  const run = newRun(lines, part.lines);
  // Writes go one after another, as they share the temporary file.
  let saving = Promise.resolve();
  const save = (say) => (saving = saving.then(() => savePart(key, lines, run.out, asWritten, log, say)));
  let finished = 0;
  const chunk = async ([from, count]) => {
    for (const [f, n] of toAsk(lines, run.out, from, count)) await claudeChunk(lines, f, n, title, text, log, dir, run);
    finished++;
    if (finished % SAVE_EVERY === 0 || finished === jobs.length) save(false);
  };
  const fail = (e) => {
    run.error ??= e;
    run.stopped = true;
  };
  const rateLimited = [];
  // Several chunks at a time: they only share the source lines, not each other's output.
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(PARALLEL, jobs.length) }, async () => {
      while (next < jobs.length && !run.stopped) {
        const job = jobs[next++];
        try {
          await chunk(job);
        } catch (e) {
          if (e.status === 429) rateLimited.push(job);
          else fail(e);
        }
      }
    }),
  );
  // Told to slow down: the chunks that were refused go one at a time.
  for (const job of rateLimited.sort((x, y) => x[0] - y[0])) {
    if (run.stopped) break;
    await chunk(job).catch(fail);
  }
  await saving; // nothing is written after the title is saved and the file dropped
  const missing = run.out.filter((l) => l === null).length;
  if (run.error || tooManyMissing(missing, lines)) {
    await save(true);
    const why = run.lastError ? `; last error: ${run.lastError.message}` : '';
    throw run.error ?? new Error(`Claude left ${missing} of ${textLines(lines)} lines untranslated${why}`);
  }
  return { lines: run.out.map((l) => l ?? ''), notes };
}

// ---- Both -----------------------------------------------------------------

async function translateLines(key, lines, title, log, dir, show, part, hold) {
  if (config.translate.deeplKey) {
    try {
      return { engine: 'DeepL', lines: await deepl(lines, dir) };
    } catch (e) {
      if (!config.translate.anthropicKey) throw e;
      log(`  DeepL ${e instanceof QuotaError ? 'allowance' : 'failed'}: ${e.message}; using ${config.translate.claudeModel}`);
      await hold.toClaude();
    }
  }
  // The notes are kept with the translation, so a cached one never pays for them again.
  const { lines: done, notes } = await claude(key, lines, title, log, dir, show, part);
  return { engine: config.translate.claudeModel, lines: done, notes };
}

// From the disk cache, or translated (within the limit) and cached.
async function translateCached(key, file, lines, title, log, dir, show) {
  const { files, hit } = await cached(key, async () => {
    const part = await loadPart(key, lines);
    // A cached translation costs nothing, so the limit is only checked here.
    // DeepL translates the whole title again; Claude only what is missing.
    const hold = await checkLimit(lines, dir, jobsFor(lines, part.lines), !part.notes);
    try {
      const t = await translateLines(key, lines, title, log, { ...dir, paid: hold.paid }, show, part, hold);
      const s = await changeSpend((sp) => { sp.translations++; }).catch(() => null);
      if (s) log(`  translation spend this month: US$${s.usd.toFixed(4)} (${s.translations} translation(s))`);
      return [{ name: file, data: Buffer.from(JSON.stringify(t)) }];
    } finally {
      hold.release();
    }
  });
  await dropPart(key); // the title is saved
  const t = JSON.parse(files[0].data.toString('utf8'));
  if (hit) log(`  cached translation (${t.engine})`);
  // The show keeps this episode's terms, from a cached translation too.
  if (show && Array.isArray(t.notes?.glossary)) await saveTerms(show, dir.src, dir.dst, { glossary: t.notes.glossary, other: t.notes.other, lines, log });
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

// ---- On-screen signs --------------------------------------------------------
// Signs one language lacks (v0.25-M1): phone messages, signboards, captions.
// Claude only, one request per direction, no retry and a short timeout, as the
// play waits for it. Same monthly limit and number check as the lines above.
// Nothing here fails a subtitle: a text without a translation stays as it is.

const SIGN_MAX_TEXTS = 150;
const SIGN_MAX_CHARS = 6000;
const SIGN_MAX_TOKENS = 16000;
export const SIGN_TIMEOUT = { ms: 10000 }; // the tests shorten it

const signsSystem = (dir, title) =>
  [
    `These are on-screen signs from a film or series${title ? ` ("${title}")` : ''}: phone messages, signboards, captions.`,
    `Translate each into ${dir === EN_ZH ? 'Simplified Chinese' : 'English'}, short and natural. Names as usual; song lyrics as lyrics.`,
    'Translate every numbered text on its own, keeping the same numbers. Never merge, split or skip one.',
    `With each return ${dir.startKey}: the first ${dir === EN_ZH ? 'three words' : 'four characters'} of that text, copied exactly.`,
    ...(dir === ZH_EN ? ['Leave no Chinese characters in the English.'] : []),
  ].join('\n');

// What a translation must hold to be drawn as that language (src/ass.js).
const inLanguage = (dir, t) =>
  dir === EN_ZH ? /\p{Script=Han}/u.test(t) : /\p{Script=Latin}/u.test(t) && !/\p{Script=Han}/u.test(t);

// The first texts that fit the caps (the caller puts the longest shown first).
function withinCaps(texts) {
  const out = [];
  let chars = 0;
  for (const t of new Set(texts)) {
    if (out.length === SIGN_MAX_TEXTS) break;
    if (chars + t.length > SIGN_MAX_CHARS) continue;
    chars += t.length;
    out.push(t);
  }
  return out;
}

// One request. Returns [[text, translation], ...] for those that came back right.
async function askSigns(texts, dir, title, hold) {
  const items = texts.map((t, i) => ({ i, [dir.src]: oneLine(t) }));
  const abort = new AbortController();
  let timer;
  // Over the whole answer: the SDK's own timeout ends when the headers are in.
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => {
      abort.abort();
      reject(new Error(`no answer within ${SIGN_TIMEOUT.ms / 1000} s`));
    }, SIGN_TIMEOUT.ms);
  });
  let res;
  try {
    res = await Promise.race([
      late,
      anthropic().messages.create({
        model: config.translate.claudeModel,
        max_tokens: SIGN_MAX_TOKENS,
        system: signsSystem(dir, title),
        output_config: { effort: 'low', format: { type: 'json_schema', schema: dir.schema } },
        messages: [{ role: 'user', content: `Translate:\n${JSON.stringify(items)}` }],
      }, { maxRetries: 0, timeout: SIGN_TIMEOUT.ms, signal: abort.signal }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  const cost = claudeCost(res.usage);
  await addSpend(cost, () => hold.paid(cost));
  if (res.stop_reason !== 'end_turn') throw new Error(`Claude stopped early (${res.stop_reason})`);
  const { out, bad } = checkLines(items, JSON.parse(res.content.find((b) => b.type === 'text')?.text).lines, dir);
  const done = texts.flatMap((t, i) => (out[i] && inLanguage(dir, out[i]) ? [[t, oneLine(out[i])]] : []));
  if (!done.length) throw new Error(bad || 'no usable translation in the answer');
  return done;
}

/**
 * Translate on-screen signs into 'zh' (from English) or 'en' (from Chinese).
 * Returns a Map of text to translation, without the texts that got none. Never
 * throws. Saved per set of texts, so the same set is paid for once.
 * `cachedOnly` (a search that never translates): only what is saved.
 */
export async function translateSigns(texts, { to, title = null, log = console.log, cachedOnly = false } = {}) {
  const dir = to === 'zh' ? EN_ZH : ZH_EN;
  const wanted = withinCaps(texts).sort();
  if (!wanted.length) return new Map();
  const left = (why) => {
    log(`  signs not translated into ${dir.language}: ${why}`);
    return new Map();
  };
  const { signs, anthropicKey, monthlyLimitUsd } = config.translate;
  if (!signs || !anthropicKey || monthlyLimitUsd === 0) return left('sign translation is off or not set up');
  try {
    const key = `translate:signs:v1:${to}:${sha1(JSON.stringify(wanted))}`;
    const { files, hit } = await cached(key, async () => {
      const hold = await checkLimit(wanted, dir, [[0, wanted.length]], false, true);
      try {
        const done = await askSigns(wanted, dir, title, hold);
        return [{ name: 'signs.json', data: Buffer.from(JSON.stringify(done)) }];
      } finally {
        hold.release();
      }
    }, { cacheOnly: cachedOnly });
    const done = new Map(JSON.parse(files[0].data.toString('utf8')));
    log(`  signs: ${done.size} of ${wanted.length} translated into ${dir.language}${hit ? ' (cached)' : ''}`);
    return done;
  } catch (e) {
    return left(e.code === 'NOT_CACHED' ? 'this search never translates' : e.message);
  }
}
