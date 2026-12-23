// One Chinese name per character across a show's episodes (and within a film),
// although the files come from different translators. Claude is asked only to
// list the names found in a sample of the finished lines; the subtitle is never
// sent for translation here. Nothing in the answer is trusted unless the lines
// bear it out, and whatever is not certain is left as it was.
//
// logs/characters/<imdbId>.json:
//   names:    { "<English name>": { zh, human, other: [...] } }
//   episodes: { "<season>x<episode>" or "movie": { "<lines hash>": { forms, human } } }
// Delete a show's file to start its names afresh.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { splitLangs } from './detect.js';
import { cleanEnglish } from './merge.js';
import { addSpend, anthropic, claudeCost, monthSpend } from './translate.js';

const TIMEOUT_MS = 10_000;
const MAX_PAIRS = 150;
// Of the 6,000 input tokens, what the pairs may take; the rest is the prompt.
const MAX_PAIR_TOKENS = 5600;
const MAX_INPUT_TOKENS = 6000;
const MAX_OUTPUT_TOKENS = 600;
const MIN_NAMES = 3;
const MIN_PAIRS = 2;
// A Chinese form is a name's only when most lines holding it are about that
// name (this line or the one next to it), so an everyday word never becomes one.
const MIN_OWN_SHARE = 0.6;
const KEPT_ANSWERS = 5; // per episode, one per set of lines

const FORM = /^\p{Script=Han}{2,8}$/u;

// ---- Reading the cues -----------------------------------------------------

// Capitalised in English without being anybody's name.
const NOT_NAMES = new Set(('Mr Mrs Ms Miss Dr Sir Madam Mom Mum Dad God Lord Jesus Christ Okay Yeah Hey '
  + 'Monday Tuesday Wednesday Thursday Friday Saturday Sunday January February March April June July August '
  + 'September October November December English Chinese Christmas').split(' '));
const WORD = /\p{L}+(?:['’]\p{L}+)*/gu;
const bare = (w) => w.replace(/(?:n['’]t|['’](?:s|m|d|ll|re|ve))$/i, '');
const CAPITALISED = /^\p{Lu}[\p{L}'’]*\p{Ll}/u;
// The text before a word that makes its capital mean nothing.
const ABBREVIATION = /\b(?:Mr|Mrs|Ms|Dr|St|Prof|Sgt|Lt|Capt|Col|Gen|Mt)\.\s*$/;
const startsSentence = (before) => {
  if (ABBREVIATION.test(before)) return false;
  const t = before.replace(/[\s"'“”‘’«»()[\]♪#*_<>/-]+$/u, '');
  return !t || /[.!?…:;—–]$/.test(t) || /(?:^|\s)-$/.test(before.trimEnd());
};

// The pairs of each cue that has both languages.
const pairsOf = (cues) => cues.map((c, i) => {
  const { zh, en } = splitLangs(c.text);
  return { i, zh: zh.trim(), en: cleanEnglish(en) };
});

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hasName = (en, name) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(name)}(?![\\p{L}\\p{N}])`, 'u').test(en);

// Words that look like names: capitalised in the middle of a sentence, more
// often than the same word is written in lower case.
export function nameCandidates(cues) {
  const mid = new Map();
  const lower = new Map();
  for (const p of pairsOf(cues)) {
    for (const m of p.en.matchAll(WORD)) {
      const w = bare(m[0]);
      if (/^\p{Ll}/u.test(w)) lower.set(w, (lower.get(w) || 0) + 1);
      else if (CAPITALISED.test(w) && !NOT_NAMES.has(w) && !startsSentence(p.en.slice(0, m.index))) mid.set(w, (mid.get(w) || 0) + 1);
    }
  }
  return [...mid].filter(([w, n]) => n > (lower.get(w.toLowerCase()) || 0)).map(([w]) => w);
}

const tokens = (s) => {
  const ascii = s.replace(/[^\x00-\x7f]/g, '').length;
  return Math.ceil(ascii / 3.5) + (s.length - ascii);
};

// The pairs sent: a few for every name in turn, the most named first, so each
// has the two it needs. Returns { pairs, names }, names being those with two.
export function samplePairs(cues) {
  const all = pairsOf(cues).filter((p) => p.zh && p.en);
  const lists = nameCandidates(cues)
    .map((name) => ({ name, found: all.filter((p) => hasName(p.en, name)) }))
    .filter((l) => l.found.length >= MIN_PAIRS)
    .sort((a, b) => b.found.length - a.found.length);
  const chosen = new Set();
  let used = 0;
  let full = false;
  const add = (p) => {
    if (full || chosen.has(p)) return;
    const cost = tokens(JSON.stringify([p.en, p.zh])) + 1;
    if (chosen.size >= MAX_PAIRS || used + cost > MAX_PAIR_TOKENS) { full = true; return; }
    chosen.add(p);
    used += cost;
  };
  for (const l of lists) l.found.slice(0, MIN_PAIRS).forEach(add);
  for (let k = MIN_PAIRS; !full && lists.some((l) => k < l.found.length); k++) {
    for (const l of lists) if (l.found[k]) add(l.found[k]);
  }
  return { pairs: all.filter((p) => chosen.has(p)).map((p) => [p.en, p.zh]), names: lists.map((l) => l.name) };
}

// ---- Asking ---------------------------------------------------------------

const SCHEMA = {
  type: 'object',
  properties: {
    names: {
      type: 'array',
      items: {
        type: 'object',
        properties: { en: { type: 'string' }, zh: { type: 'array', items: { type: 'string' } } },
        required: ['en', 'zh'],
        additionalProperties: false,
      },
    },
  },
  required: ['names'],
  additionalProperties: false,
};

const SYSTEM = 'You are given pairs of subtitle lines, [English, Chinese], from one film or TV episode. '
  + 'List the people (characters) named in the English lines. For each, give en (the name exactly as written in English) '
  + 'and zh (every Chinese form of that name, copied exactly from the Chinese lines of those pairs: the name only, without titles or other words). '
  + 'Leave out places, organisations and anything you are not sure is a person. Do not translate or invent.';

const noTemperature = new Set(); // models that refused it

async function send(params, options) {
  const model = params.model;
  if (!noTemperature.has(model)) {
    try {
      return await anthropic().messages.create({ ...params, temperature: 0 }, options);
    } catch (e) {
      if (e.status !== 400 || !/temperature/i.test(e.message)) throw e;
      noTemperature.add(model);
    }
  }
  return anthropic().messages.create(params, options);
}

// The answer's entries, or throws when it is not in the asked form.
function parseAnswer(res) {
  if (res.stop_reason !== 'end_turn') throw new Error(`stopped early (${res.stop_reason})`);
  const got = JSON.parse(res.content.find((b) => b.type === 'text')?.text);
  if (!Array.isArray(got?.names) || !got.names.every((n) => typeof n?.en === 'string' && Array.isArray(n.zh) && n.zh.every((z) => typeof z === 'string'))) {
    throw new Error('answer not in the asked form');
  }
  return got.names;
}

async function ask(pairs, { log, timeoutMs }) {
  const content = JSON.stringify(pairs);
  const limit = config.translate.monthlyLimitUsd;
  const estimate = claudeCost({ input_tokens: MAX_INPUT_TOKENS, output_tokens: MAX_OUTPUT_TOKENS });
  // A spend file that can't be read throws here, and nothing is asked.
  if (limit != null && (limit <= 0 || (await monthSpend({ strict: true })).usd + estimate > limit)) {
    log('character names: not asked, monthly translation limit reached');
    return null;
  }
  const model = config.translate.claudeModel;
  const params = {
    model,
    max_tokens: MAX_OUTPUT_TOKENS,
    system: SYSTEM,
    // Haiku 5.5 thinks by itself otherwise, which would use up the answer's room.
    ...(model.includes('haiku') && { thinking: { type: 'disabled' } }),
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
    messages: [{ role: 'user', content }],
  };
  const abort = new AbortController();
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(Object.assign(new Error(`no answer within ${timeoutMs / 1000}s`), { timedOut: true }));
      abort.abort();
    }, timeoutMs);
  });
  try {
    const request = send(params, { maxRetries: 0, timeout: timeoutMs * 2, signal: abort.signal });
    const res = await Promise.race([request, late]);
    await addSpend(claudeCost(res.usage));
    log(`character names: asked ${model} about ${pairs.length} line pairs (US$${claudeCost(res.usage).toFixed(4)})`);
    return parseAnswer(res);
  } catch (e) {
    // A request given up on may still be billed: counted at the estimate.
    if (e.timedOut) await addSpend(estimate);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// ---- Checking the answer --------------------------------------------------

// { "<name>": [forms, most used first] }, keeping only what the lines show.
export function verified(answer, cues) {
  const all = pairsOf(cues);
  const candidates = new Set(nameCandidates(cues));
  const out = new Map();
  for (const { en, zh } of answer) {
    const words = en.split(' ');
    if (!words.every((w) => candidates.has(w))) continue;
    const own = all.map((p) => hasName(p.en, en));
    const forms = [];
    for (const form of new Set(zh)) {
      if (!FORM.test(form)) continue;
      const holding = all.map((p, k) => (p.zh.includes(form) ? k : -1)).filter((k) => k >= 0);
      const count = holding.filter((k) => own[k]).length;
      const near = holding.filter((k) => own[k] || own[k - 1] || own[k + 1]).length;
      if (count >= MIN_PAIRS && near / holding.length >= MIN_OWN_SHARE) forms.push({ form, count, first: holding[0] });
    }
    forms.sort((a, b) => b.count - a.count || a.first - b.first);
    if (forms.length) out.set(en, forms.map((f) => f.form));
  }
  return Object.fromEntries(out);
}

// ---- The show's glossary --------------------------------------------------

const object = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const goodEntry = (e) => object(e) && FORM.test(e.zh) && Array.isArray(e.other) && e.other.every((f) => FORM.test(f));

async function readGlossary(file) {
  let g;
  try {
    g = JSON.parse(await readFile(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return { names: {}, episodes: {} };
    throw e;
  }
  if (!object(g) || !object(g.names) || !object(g.episodes) || !Object.values(g.names).every(goodEntry)) throw new Error(`${path.basename(file)} is not a glossary`);
  return g;
}

// A human file's form wins over one from a machine translation; otherwise the
// first one stays, and the others are remembered.
function learn(glossary, forms, human) {
  for (const [name, found] of Object.entries(forms)) {
    const e = Object.hasOwn(glossary.names, name) ? glossary.names[name] : null;
    const zh = !e || (human && !e.human) ? found[0] : e.zh;
    const other = [...new Set([...(e ? [e.zh, ...e.other] : []), ...found])].filter((f) => f !== zh);
    glossary.names[name] = { zh, human: Boolean(e?.human) || (human && zh === found[0]), other };
  }
}

// ---- Replacing ------------------------------------------------------------

// `text` with `from` replaced, except where it is part of one of `longer`.
function replaceOutside(text, from, to, longer) {
  const covered = [];
  for (const l of longer) {
    for (let at = text.indexOf(l); at >= 0; at = text.indexOf(l, at + 1)) covered.push([at, at + l.length]);
  }
  let out = '';
  let done = 0;
  for (let at = text.indexOf(from); at >= 0; at = text.indexOf(from, at + 1)) {
    if (at < done || covered.some(([a, b]) => at < b && at + from.length > a)) continue;
    out += text.slice(done, at) + to;
    done = at + from.length;
  }
  return out + text.slice(done);
}

// Every other form of a name replaced by its chosen one, in the Chinese line of
// cues whose English line has that name. `forms`: what this episode showed.
function apply(cues, glossary, forms) {
  const owners = new Map(); // form -> names it stands for
  const of = new Map(); // name -> its forms
  for (const [name, list] of [...Object.entries(glossary.names).map(([n, e]) => [n, [e.zh, ...e.other]]), ...Object.entries(forms)]) {
    if (!of.has(name)) of.set(name, new Set());
    for (const f of list) {
      of.get(name).add(f);
      if (!owners.has(f)) owners.set(f, new Set());
      owners.get(f).add(name);
    }
  }
  const shared = (f) => owners.get(f).size > 1;
  const every = [...owners.keys()];
  const changes = [];
  for (const [name, list] of of) {
    const to = Object.hasOwn(glossary.names, name) ? glossary.names[name].zh : null;
    if (!to || shared(to)) continue;
    for (const from of list) {
      // One form inside the other is a short or long way of saying it, not another translation.
      if (from === to || shared(from) || to.includes(from) || from.includes(to)) continue;
      changes.push({ name, from, to, longer: every.filter((f) => f !== from && f.includes(from)) });
    }
  }
  let count = 0;
  const out = cues.map((c) => {
    const en = cleanEnglish(splitLangs(c.text).en);
    const mine = changes.filter((x) => hasName(en, x.name));
    if (!mine.length) return c;
    const text = c.text.split('\n').map((line) => {
      if (!/\p{Script=Han}/u.test(line)) return line;
      return mine.reduce((t, x) => replaceOutside(t, x.from, x.to, x.longer), line);
    }).join('\n');
    if (text === c.text) return c;
    count++;
    return { ...c, text };
  });
  return { cues: out, count };
}

// ---- The whole step -------------------------------------------------------

const queues = new Map(); // file -> the work on it, one at a time
export const queued = () => queues.size; // for tests

async function work(cues, { file, key, mayAsk, human, log, timeoutMs }) {
  const glossary = await readGlossary(file);
  const answers = Object.hasOwn(glossary.episodes, key) ? glossary.episodes[key] : {};
  const hash = createHash('sha1').update(JSON.stringify(cues.map((c) => c.text))).digest('hex');
  let forms = answers[hash]?.forms;
  if (!forms && mayAsk && config.translate.anthropicKey) {
    const { pairs, names } = samplePairs(cues);
    if (names.length >= MIN_NAMES) {
      try {
        const answer = await ask(pairs, { log, timeoutMs });
        if (answer) {
          forms = verified(answer, cues);
          learn(glossary, forms, human);
          const kept = Object.entries({ ...answers, [hash]: { forms, human } }).slice(-KEPT_ANSWERS);
          glossary.episodes[key] = Object.fromEntries(kept);
          await mkdir(path.dirname(file), { recursive: true });
          await writeFile(`${file}.tmp`, JSON.stringify(glossary, null, 2));
          await rename(`${file}.tmp`, file);
        }
      } catch (e) {
        log(`character names: request failed: ${e.message}`);
      }
    }
  }
  const r = apply(cues, glossary, forms || {});
  if (r.count) log(`== Character names: made consistent in ${r.count} cue(s)`);
  return r.cues;
}

/**
 * The finished cues ("Chinese\nEnglish") with each character's Chinese name made
 * the same as in the show's other episodes. Never throws: on any trouble the
 * cues come back as they were.
 * `ask: false` (prefetch, background and self-check searches) makes no request
 * and writes nothing, but uses the names already known. `human: false` for
 * machine-translated Chinese. `script: 'traditional'` output is left alone.
 */
export async function consistentNames(cues, { imdbId, season = null, episode = null, ask: mayAsk = true, human = true, script = null, log = console.log, timeoutMs = TIMEOUT_MS }) {
  if (!config.consistentNames || script === 'traditional' || !/^tt\d+$/.test(imdbId)) return cues;
  const file = path.join(config.logsDir, 'characters', `${imdbId}.json`);
  const key = episode == null ? 'movie' : `${season}x${episode}`;
  const done = (queues.get(file) || Promise.resolve())
    .then(() => work(cues, { file, key, mayAsk, human, log, timeoutMs }))
    .catch((e) => {
      log(`character names: skipped: ${e.message}`);
      return cues;
    });
  queues.set(file, done);
  // Nothing kept once the last one is done: the promise holds the whole subtitle.
  done.then(() => {
    if (queues.get(file) === done) queues.delete(file);
  });
  return done;
}
