import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { config } from './config.js';
import { getJson } from './http.js';
import { cached } from './cache.js';

// Machine translation of an English subtitle into Simplified Chinese, for
// titles with no Chinese subtitle anywhere. DeepL is tried first; when its
// allowance is used up, or it fails, Claude Haiku takes over.
// Each translation is cached by the English file's content, so a title is
// only translated once.

const oneLine = (t) => String(t).split('\n').map((s) => s.trim()).filter(Boolean).join(' ');
// Sound tags like "[door slams]" or "(laughs)" are left out of what is sent.
const speech = (t) => oneLine(t).replace(/[[(][^\])]*[\])]/g, ' ').replace(/\s+/g, ' ').trim();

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

async function readSpend() {
  const month = monthOf();
  try {
    const s = JSON.parse(await readFile(spendFile(), 'utf8'));
    if (s.month === month && Number.isFinite(s.usd)) return { month, usd: s.usd, translations: s.translations || 0 };
  } catch {
    // no file yet, or unreadable: nothing spent this month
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
export async function monthSpend() {
  await spendQueue;
  return readSpend();
}

const addSpend = (usd) => (usd > 0 ? changeSpend((s) => { s.usd += usd; }) : Promise.resolve());

const claudePrice = () => config.translate.claudePrices[config.translate.claudeModel] ?? config.translate.claudePrices.other;
const claudeCost = (usage = {}) => {
  const p = claudePrice();
  const input = (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0);
  return (input * p.input + (usage.output_tokens || 0) * p.output) / 1e6;
};
const deeplFree = () => config.translate.deeplKey.endsWith(':fx');
const deeplCost = (chars) => (deeplFree() ? 0 : (chars * config.translate.deeplUsdPerMillionChars) / 1e6);

// Rough cost of translating these lines, to check before starting. Claude:
// about 3.5 characters a token plus the numbering of each line, the system
// prompt per 120-line request, and about 30 tokens of answer a line (a
// 120-line chunk comes back as about 3,300). The dearer engine counts, as
// DeepL can hand over to Claude.
function estimateCost(lines) {
  const chars = lines.reduce((n, l) => n + l.length, 0);
  const costs = [];
  if (config.translate.deeplKey) costs.push(deeplCost(chars));
  if (config.translate.anthropicKey) {
    const p = claudePrice();
    const input = chars / 3.5 + lines.length * 15 + Math.ceil(lines.length / 120) * 500;
    costs.push((input * p.input + lines.length * 30 * p.output) / 1e6);
  }
  return Math.max(0, ...costs);
}

async function checkLimit(lines) {
  const limit = config.translate.monthlyLimitUsd;
  if (limit == null) return;
  const spent = (await monthSpend()).usd;
  const next = estimateCost(lines);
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

async function deepl(lines) {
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
        body: JSON.stringify({ text: batch.map((l, k) => tagged(l, i + k)), source_lang: 'EN', target_lang: 'ZH-HANS', tag_handling: 'xml' }),
      });
    } catch (e) {
      if (e.status === 456) throw new QuotaError('DeepL allowance used up');
      throw e;
    }
    await addSpend(deeplCost(batch.reduce((n, l) => n + l.length, 0)));
    const got = (res.translations || []).map((t) => t.text);
    if (got.length !== batch.length) throw new Error(`DeepL returned ${got.length} lines for ${batch.length}`);
    const zh = got.map((t, k) => untag(t, i + k));
    const bad = zh.findIndex((t) => t === null);
    if (bad >= 0) throw new Error(`DeepL answer out of order at line ${i + bad + 1}`);
    out.push(...zh.map((t, k) => (batch[k] ? t : '')));
  }
  return out;
}

// ---- Claude ---------------------------------------------------------------

const CHUNK = 120; // lines per request
const CONTEXT = 6; // earlier lines shown for context, not translated again
const SCHEMA = {
  type: 'object',
  properties: {
    lines: {
      type: 'array',
      items: {
        type: 'object',
        properties: { i: { type: 'integer' }, en_start: { type: 'string' }, zh: { type: 'string' } },
        required: ['i', 'en_start', 'zh'],
        additionalProperties: false,
      },
    },
  },
  required: ['lines'],
  additionalProperties: false,
};

let client = null;
const anthropic = () =>
  (client ??= new Anthropic({
    apiKey: config.translate.anthropicKey,
    maxRetries: 2,
    // Through the global fetch, so the tests' stub sees these calls too.
    fetch: (...args) => globalThis.fetch(...args),
  }));

const system = (title) =>
  [
    `You translate English film and TV subtitles into Simplified Chinese${title ? ` for "${title}"` : ''}.`,
    'Write natural, spoken Mandarin as a professional subtitler would: short, idiomatic, matching each speaker\'s tone.',
    'Translate every numbered line on its own, one Chinese line per English line, keeping the same numbers. Never merge, split or skip lines.',
    'A sentence often runs over two or more lines. Then translate only the words on each line, even if that leaves a fragment; never move words to the line before or after.',
    'With each line return en_start: the first three words of that English line, copied exactly.',
    'Keep names as commonly rendered in Chinese, or as is if there is no usual Chinese form. Use Chinese punctuation.',
    'Lines marked as context are only there for meaning; do not return them.',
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

/**
 * Check an answer against the lines asked for. Returns { out, bad }: out holds
 * the Chinese per line and bad says why the answer can't be trusted (null when
 * it can). An answer is misnumbered when a number is out of range or out of
 * order, an en_start doesn't start its line, or any line is left out. Left-out
 * lines matter even at the end: when the model merges sentences that run over
 * several cues and splits them again, its Chinese drifts ahead of the numbers
 * and the last numbers of the chunk come back empty (Hell's Kitchen S21E01).
 * Such drift can start anywhere before the gap, so a misnumbered answer is
 * not used at all: every line of it is null.
 */
export function checkAnswer(items, answer) {
  const blank = () => items.map((it) => (it.en ? null : ''));
  const out = blank();
  const from = items[0]?.i ?? 0;
  const fail = (bad) => ({ out: blank(), bad });
  let last = -1;
  for (const a of Array.isArray(answer) ? answer : []) {
    const p = Number.isInteger(a?.i) ? a.i - from : -1;
    if (p < 0 || p >= items.length || p <= last) return fail(`line ${a?.i} out of order`);
    if (items[p].en) {
      if (!startsLine(a.en_start, items[p].en)) return fail(`line ${a.i + 1} answered for "${a.en_start}"`);
      if (typeof a.zh === 'string') out[p] = a.zh;
    }
    last = p;
  }
  const left = items.filter((it, p) => out[p] === null);
  if (left.length) return fail(`${left.length} line(s) left out, from line ${left[0].i + 1}`);
  return { out, bad: null };
}

// One chunk: asked again once if the answer looks misnumbered, then in two
// halves. A half that still fails is left without Chinese.
async function claudeChunk(lines, from, title, log) {
  const count = Math.min(CHUNK, lines.length - from);
  const span = (f, n) => `lines ${f + 1}-${f + n}`;
  let r = await askClaude(lines, from, count, title);
  if (!r.bad) return r.out;
  log(`  translation ${span(from, count)}: ${r.bad}; asking again`);
  r = await askClaude(lines, from, count, title);
  if (!r.bad) return r.out;
  log(`  translation ${span(from, count)}: ${r.bad} again; asking in halves`);
  const half = Math.ceil(count / 2);
  const out = [];
  for (const [f, n] of [[from, half], [from + half, count - half]]) {
    if (n <= 0) continue;
    const h = await askClaude(lines, f, n, title);
    if (h.bad) log(`  translation ${span(f, n)}: ${h.bad}; its ${h.out.filter((l) => l === null).length} line(s) left without Chinese`);
    out.push(...h.out);
  }
  return out;
}

async function askClaude(lines, from, count, title) {
  const before = lines.slice(Math.max(0, from - CONTEXT), from).map((l) => `(context) ${l}`);
  const items = lines.slice(from, from + count).map((l, k) => ({ i: from + k, en: l }));
  const res = await anthropic().messages.create({
    model: config.translate.claudeModel,
    max_tokens: 8000,
    system: system(title),
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
    messages: [{ role: 'user', content: `${before.length ? `${before.join('\n')}\n\n` : ''}Translate:\n${JSON.stringify(items)}` }],
  });
  await addSpend(claudeCost(res.usage));
  if (res.stop_reason !== 'end_turn') throw new Error(`Claude stopped early (${res.stop_reason})`);
  const text = res.content.find((b) => b.type === 'text')?.text;
  return checkAnswer(items, JSON.parse(text).lines);
}

// Chunks translated at once. A 120-line chunk comes back as about 3,300 tokens
// and each request reserves MAX_TOKENS against the output-token rate limit
// (80K a minute on a new account), so 8 x 8,000 stays under it.
const PARALLEL = 8;

async function claude(lines, title, log) {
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
          parts[k] = await claudeChunk(lines, starts[k], title, log);
        } catch (e) {
          if (e.status !== 429) throw e;
          rateLimited.push(k);
        }
      }
    }),
  );
  // Told to slow down: the chunks that were refused go one at a time.
  for (const k of rateLimited.sort((a, b) => a - b)) parts[k] = await claudeChunk(lines, starts[k], title, log);
  const out = parts.flat();
  const missing = out.filter((l) => l === null).length;
  if (missing > lines.length * 0.05) throw new Error(`Claude left ${missing} of ${lines.length} lines untranslated`);
  return out.map((l) => l ?? '');
}

// ---- Both -----------------------------------------------------------------

async function translateLines(lines, title, log) {
  if (config.translate.deeplKey) {
    try {
      return { engine: 'DeepL', lines: await deepl(lines) };
    } catch (e) {
      if (!config.translate.anthropicKey) throw e;
      log(`  DeepL ${e instanceof QuotaError ? 'allowance' : 'failed'}: ${e.message}; using ${config.translate.claudeModel}`);
    }
  }
  return { engine: config.translate.claudeModel, lines: await claude(lines, title, log) };
}

/**
 * Translate an English subtitle's cues. Returns { engine, lines } with one
 * Chinese line per cue ('' where there was nothing to translate).
 */
export async function translateCues(reference, { title = null, log = console.log } = {}) {
  const lines = reference.cues.map((c) => speech(c.text));
  const { files, hit } = await cached(`translate:zh-hans:v2:${reference.hash}`, async () => {
    // A cached translation costs nothing, so the limit is only checked here.
    await checkLimit(lines);
    const t = await translateLines(lines, title, log);
    const s = await changeSpend((sp) => { sp.translations++; }).catch(() => null);
    if (s) log(`  translation spend this month: US$${s.usd.toFixed(4)} (${s.translations} translation(s))`);
    return [{ name: 'zh.json', data: Buffer.from(JSON.stringify(t)) }];
  });
  const t = JSON.parse(files[0].data.toString('utf8'));
  if (hit) log(`  cached translation (${t.engine})`);
  return t;
}
