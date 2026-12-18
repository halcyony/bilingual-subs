#!/usr/bin/env node
// Compares machine-translation options on real episodes, for the owner's
// choice of model and prompt (v0.9-M14). It changes nothing in how the add-on
// runs: src/translate.js is used as it is, and the option under test is put
// into each request on its way out (model, extra prompt text), through a
// wrapper around fetch that also records the API usage of every request.
//
// Since v0.9-M15 src/translate.js writes its own show notes first and uses a
// 16,000 cap. Option "prod" runs it exactly so (no switches). The other
// options keep their M14 meaning: the production notes request is refused on
// its way out (it costs nothing, and the chunks go without notes), and
// "haiku-asis" puts the old 8,000 cap back.
//
//   node bin/compare-translation.js [--out out/compare-translation] [--budget 3]
//        [--only hk:haiku,elsbeth:sonnet] [--opus-episode elsbeth] [--prepare-only]
//
// Each run is kept in <out>/runs/<episode>-<option>.json and skipped when it
// is there already, so the script can be re-run without paying twice.
// <out>/samples.md gets the lines where the options differ most.
// Needs ANTHROPIC_API_KEY (and OPENSUBTITLES_API_KEY for an English file
// that is not in the download cache yet).
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { parseArgs } from 'node:util';
import Anthropic from '@anthropic-ai/sdk';
import { config, ROOT } from '../src/config.js';
import { cached } from '../src/cache.js';
import { decode } from '../src/encoding.js';
import { parse } from '../src/subtitle.js';
import { translateCues } from '../src/translate.js';
import * as opensubtitles from '../src/providers/opensubtitles.js';

const { values } = parseArgs({
  options: {
    out: { type: 'string', default: path.join(ROOT, 'out', 'compare-translation') },
    budget: { type: 'string', default: '3' },
    only: { type: 'string' },
    'opus-episode': { type: 'string', default: 'elsbeth' },
    'prepare-only': { type: 'boolean', default: false },
  },
});
const OUT = path.resolve(values.out);
const BUDGET = Number(values.budget);
const DOWNLOAD_CACHE = config.cacheDir;

// US$ per million tokens, from platform.claude.com/docs/en/about-claude/pricing
// (checked 2026-12-18; Haiku's price is for prompts up to 100K tokens).
const PRICES = {
  'claude-haiku-5-5': { in: 0.1, out: 0.5 },
  'claude-sonnet-5-5': { in: 2, out: 10 },
  'claude-opus-5-5': { in: 4, out: 20 },
};
const cost = (model, u) => (u.input_tokens * PRICES[model].in + u.output_tokens * PRICES[model].out) / 1e6;

const EPISODES = [
  { key: 'hk', label: "Hell's Kitchen US S21E01", title: "Hell's Kitchen", imdbId: 'tt0437005', season: 21, episode: 1, english: 'opensubtitles:7110757' },
  { key: 'elsbeth', label: 'Elsbeth S01E01', title: 'Elsbeth', imdbId: 'tt26591110', season: 1, episode: 1, english: null },
  { key: '18again', label: '18 Again S01E03', title: '18 Again', imdbId: 'tt12846096', season: 1, episode: 3, english: 'opensubtitles:6746358' },
];

const OPTIONS = [
  // What ran before v0.9-M15: 8,000 max_tokens, thinking left to the model.
  { key: 'haiku-asis', label: 'Haiku 5.5, cap 8000 (before v0.9-M15)', model: 'claude-haiku-5-5', maxTokens: 8000 },
  // src/translate.js as it is, nothing changed on the way out (v0.9-M15).
  { key: 'prod', label: 'Haiku 5.5 as in production (v0.9-M15)', model: 'claude-haiku-5-5', production: true },
  // The rest get a 16,000 cap: at 8,000 a chunk that Haiku thinks about runs
  // out of room and the whole translation fails (Hell's Kitchen S21E01).
  { key: 'haiku', label: 'Haiku 5.5', model: 'claude-haiku-5-5' },
  { key: 'haiku-nothink', label: 'Haiku 5.5, thinking off', model: 'claude-haiku-5-5', thinking: { type: 'disabled' } },
  { key: 'haiku-ctx', label: 'Haiku 5.5 + show notes', model: 'claude-haiku-5-5', notes: true },
  { key: 'sonnet', label: 'Sonnet 5.5', model: 'claude-sonnet-5-5' },
  { key: 'opus', label: 'Opus 5.5', model: 'claude-opus-5-5', episodes: [values['opus-episode']] },
];
const MAX_TOKENS = 16000;

const only = values.only ? new Set(values.only.split(',')) : null;
const wanted = (ep, opt) => (!opt.episodes || opt.episodes.includes(ep.key)) && (!only || only.has(`${ep.key}:${opt.key}`));

// ---- fetch wrapper: the option under test, and usage --------------------

const realFetch = globalThis.fetch;
let current = null; // { model, systemExtra, usage, requests }
const addUsage = (run, u) => {
  run.usage.input_tokens += u.input_tokens || 0;
  run.usage.output_tokens += u.output_tokens || 0;
  run.requests += 1;
};
globalThis.fetch = async (input, init = {}) => {
  const url = String(input?.url ?? input);
  if (!current || !url.includes('/v1/messages') || typeof init.body !== 'string') return realFetch(input, init);
  const run = current;
  const body = JSON.parse(init.body);
  // src/translate.js's own show notes request: only the "prod" option sends it.
  if (body.output_config?.format?.schema?.properties?.glossary && !run.production && !run.ownNotes) {
    return new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'notes left out for this option' } }),
      { status: 400, headers: { 'content-type': 'application/json' } });
  }
  body.model = run.model;
  if (run.maxTokens) body.max_tokens = run.maxTokens;
  if (run.thinking) body.thinking = run.thinking;
  if (run.systemExtra) body.system = `${body.system}\n\n${run.systemExtra}`;
  const headers = new Headers(init.headers);
  headers.delete('content-length');
  run.inflight += 1;
  let res;
  try {
    res = await realFetch(input, { ...init, headers, body: JSON.stringify(body) });
  } finally {
    run.inflight -= 1;
  }
  try {
    const j = await res.clone().json();
    if (j.usage) addUsage(run, j.usage);
    const text = j.content?.find((b) => b.type === 'text')?.text ?? '';
    run.perRequest.push({
      stop: j.stop_reason ?? `error ${res.status} ${j.error?.type ?? ""}`,
      out: j.usage?.output_tokens,
      textChars: text.length,
      thinking: (j.content || []).filter((b) => b.type === 'thinking').length,
      tail: j.stop_reason === 'end_turn' ? undefined : text.slice(-300),
    });
  } catch {
    // not JSON (an error page): no usage to count
  }
  return res;
};

// ---- English references -------------------------------------------------

const log = (...a) => console.log(...a);

async function englishFor(ep) {
  config.cacheDir = DOWNLOAD_CACHE;
  let id = ep.english;
  let download = null;
  const cacheFile = path.join(OUT, 'english', `${ep.key}.json`);
  if (existsSync(cacheFile)) id = JSON.parse(await readFile(cacheFile, 'utf8')).id;
  const fromCache = id ? await cached(id, null, { cacheOnly: true }).catch(() => null) : null;
  let files = fromCache?.files;
  if (!files) {
    const found = (await opensubtitles.search({ imdbId: ep.imdbId, season: ep.season, episode: ep.episode, meta: null }, log)).filter(
      (c) => c.labelLang === 'en' && !c.flags.foreignPartsOnly && !c.flags.aiTranslated && !c.flags.machineTranslated && !c.flags.multiPart,
    );
    const pick = id ? found.find((c) => c.id === id) : found.sort((a, b) => b.downloads - a.downloads)[0];
    if (!pick) throw new Error(`${ep.label}: English ${id || '(any)'} not found on OpenSubtitles`);
    id = pick.id;
    download = pick.download;
    files = (await cached(id, download)).files;
  }
  await mkdir(path.dirname(cacheFile), { recursive: true });
  await writeFile(cacheFile, JSON.stringify({ id, file: files[0].name }));
  const cues = parse(decode(files[0].data).text, files[0].name);
  const hash = createHash('sha1').update(cues.map((c) => c.text).join('\n')).digest('hex');
  return { id, fileName: files[0].name, cues, hash };
}

// Same as speech() in src/translate.js: what is sent for each cue.
const speech = (t) =>
  String(t).split('\n').map((s) => s.trim()).filter(Boolean).join(' ').replace(/[[(][^\])]*[\])]/g, ' ').replace(/\s+/g, ' ').trim();

// ---- show notes (option haiku-ctx) ---------------------------------------

const NOTES_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    register: { type: 'string' },
    glossary: {
      type: 'array',
      items: {
        type: 'object',
        properties: { en: { type: 'string' }, zh: { type: 'string' } },
        required: ['en', 'zh'],
        additionalProperties: false,
      },
    },
  },
  required: ['summary', 'register', 'glossary'],
  additionalProperties: false,
};

// One extra Haiku request that reads the whole episode first and writes
// notes every chunk then gets: what the episode is about, how people speak,
// and fixed Chinese forms for names and recurring terms, so all chunks
// (translated in parallel) use the same ones.
async function showNotes(ep, lines, run) {
  const client = new Anthropic({ apiKey: config.translate.anthropicKey, fetch: (...a) => globalThis.fetch(...a) });
  const res = await client.messages.create({
    model: run.model,
    max_tokens: 8000,
    system: 'You prepare notes for a subtitle translator who will translate an English TV episode into Simplified Chinese in separate chunks.',
    output_config: { effort: 'low', format: { type: 'json_schema', schema: NOTES_SCHEMA } },
    messages: [
      {
        role: 'user',
        content:
          `Episode: ${ep.label} ("${ep.title}"). The full English subtitle follows, one cue per line.\n\n${lines.filter(Boolean).join('\n')}\n\n` +
          'Write: summary (3 sentences: setting, who is who); register (one sentence: how people speak, e.g. formal, slang, honorifics); ' +
          'glossary: every recurring personal name, place, team, dish or technical term, with the one Chinese form to use (names as usually rendered in Chinese media, or a standard transliteration). At most 40 entries.',
      },
    ],
  });
  const notes = JSON.parse(res.content.find((b) => b.type === 'text').text);
  const text = [
    `About this episode: ${notes.summary}`,
    `How people speak: ${notes.register}`,
    'Use these Chinese forms every time:',
    ...notes.glossary.map((g) => `${g.en} = ${g.zh}`),
  ].join('\n');
  return { notes, text };
}

// ---- runs ----------------------------------------------------------------

async function runOne(ep, ref, opt) {
  const file = path.join(OUT, 'runs', `${ep.key}-${opt.key}.json`);
  if (existsSync(file)) return JSON.parse(await readFile(file, 'utf8'));
  const lines = ref.cues.map((c) => speech(c.text));
  const run = { model: opt.model, systemExtra: null, usage: { input_tokens: 0, output_tokens: 0 }, requests: 0, perRequest: [], inflight: 0,
    maxTokens: opt.production ? null : opt.maxTokens === undefined ? MAX_TOKENS : opt.maxTokens, thinking: opt.thinking ?? null,
    production: Boolean(opt.production), ownNotes: false };
  const events = [];
  const started = Date.now();
  current = run;
  let result = null;
  let failure = null;
  let notes = null;
  try {
    if (opt.notes) {
      run.ownNotes = true;
      const n = await showNotes(ep, lines, run).finally(() => { run.ownNotes = false; });
      notes = n.notes;
      run.systemExtra = n.text;
    }
    config.cacheDir = path.join(OUT, 'cache');
    result = await translateCues(
      { ...ref, hash: `${ref.hash}:${opt.key}:m14` },
      { title: ep.title, log: (m) => (events.push(String(m).trim()), log(m)) },
    );
    if (opt.production) notes = result.notes;
  } catch (e) {
    failure = e.message;
    log(`  FAILED: ${e.message}`);
  } finally {
    current = null;
  }
  // After a failure the other chunks still running are paid for too: wait for them.
  while (run.inflight > 0) await new Promise((r) => setTimeout(r, 500));
  const ms = Date.now() - started;
  const zh = result?.lines ?? [];
  const asked = lines.filter(Boolean).length;
  const empty = result ? lines.filter((l, i) => l && !zh[i]).length : null;
  const out = {
    episode: ep.key,
    option: opt.key,
    model: opt.model,
    english: ref.id,
    cues: lines.length,
    asked,
    seconds: Math.round(ms / 100) / 10,
    requests: run.requests,
    perRequest: run.perRequest,
    usage: run.usage,
    costUsd: cost(opt.model, run.usage),
    askedAgain: events.filter((e) => /asking again/.test(e)).length,
    askedInHalves: events.filter((e) => /asking in halves/.test(e)).length,
    cappedRequests: run.perRequest.filter((q) => q.stop === 'max_tokens').length,
    empty,
    failure,
    events,
    notes,
    zh,
  };
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(out, null, 1));
  return out;
}

// ---- samples: lines where the options differ most -------------------------

const bigrams = (s) => {
  const t = String(s || '').replace(/[\s\p{P}]/gu, '');
  const set = new Set();
  for (let i = 0; i < t.length - 1; i++) set.add(t.slice(i, i + 2));
  if (t.length === 1) set.add(t);
  return set;
};
const dice = (a, b) => {
  const A = bigrams(a);
  const B = bigrams(b);
  if (!A.size && !B.size) return 1;
  let n = 0;
  for (const x of A) if (B.has(x)) n++;
  return (2 * n) / (A.size + B.size);
};

function pickSamples(lines, runs, count = 15) {
  const scored = [];
  lines.forEach((en, i) => {
    if (en.split(' ').length < 3) return;
    const outs = runs.map((r) => r.zh[i] || '');
    let d = 0;
    let pairs = 0;
    for (let a = 0; a < outs.length; a++) for (let b = a + 1; b < outs.length; b++) (d += 1 - dice(outs[a], outs[b])), pairs++;
    // Names, slang and jokes are where options part ways most; a capitalised
    // word inside the line (a name) is worth a little extra.
    const name = /\s[A-Z][a-z]+/.test(en) ? 0.1 : 0;
    scored.push({ i, score: (pairs ? d / pairs : 0) + name });
  });
  scored.sort((a, b) => b.score - a.score);
  const picked = [];
  for (const s of scored) {
    if (picked.length >= count) break;
    if (picked.some((p) => Math.abs(p.i - s.i) < 8)) continue;
    picked.push(s);
  }
  return picked.sort((a, b) => a.i - b.i).map((p) => p.i);
}

const lengthStats = (zh) => {
  const n = zh.filter(Boolean).map((t) => [...t].length);
  return { mean: n.length ? n.reduce((a, b) => a + b, 0) / n.length : 0, over20: n.filter((x) => x > 20).length };
};

// ---- main ----------------------------------------------------------------

async function main() {
  if (!config.translate.anthropicKey) throw new Error('ANTHROPIC_API_KEY not set');
  config.translate.deeplKey = ''; // Claude only: DeepL is not part of this comparison
  await mkdir(OUT, { recursive: true });
  const refs = {};
  // Only the episodes a chosen run needs: each English file not cached yet is a download.
  for (const ep of EPISODES.filter((e) => values['prepare-only'] || OPTIONS.some((o) => wanted(e, o)))) {
    refs[ep.key] = await englishFor(ep);
    log(`${ep.label}: ${refs[ep.key].id} ${refs[ep.key].fileName} (${refs[ep.key].cues.length} cues)`);
  }
  if (values['prepare-only']) return;

  const all = [];
  let spent = 0;
  const haikuCost = {};
  for (const ep of EPISODES) {
    for (const opt of OPTIONS) {
      if (!wanted(ep, opt)) continue;
      const existing = path.join(OUT, 'runs', `${ep.key}-${opt.key}.json`);
      // Estimate from this episode's Haiku run, by price ratio, with room to spare.
      const ratio = (PRICES[opt.model].out / PRICES['claude-haiku-5-5'].out) * (opt.notes || opt.production ? 1.5 : 1);
      const estimate = existsSync(existing) ? 0 : (haikuCost[ep.key] ?? 0.05) * ratio * 1.5;
      if (spent + estimate > BUDGET) {
        log(`STOP: ${ep.key}:${opt.key} would pass the US$${BUDGET} budget (spent ${spent.toFixed(3)}, estimate ${estimate.toFixed(3)})`);
        continue;
      }
      log(`\n== ${ep.label} · ${opt.label}`);
      const r = await runOne(ep, refs[ep.key], opt);
      spent += r.costUsd;
      if (opt.key === 'haiku-asis' || (opt.key === 'haiku' && !r.failure)) haikuCost[ep.key] = r.costUsd;
      log(`  US$${r.costUsd.toFixed(4)}, ${r.seconds}s, ${r.requests} requests, ${r.empty ?? '-'} empty, asked again ${r.askedAgain}, halves ${r.askedInHalves}, at max_tokens ${r.cappedRequests}${r.failure ? `, FAILED ${r.failure}` : ''}`);
      all.push({ ep, opt, r });
    }
  }

  // Summary table and samples, for the report.
  const md = ['# Translation comparison: raw results', '', `Total spent in these runs: US$${spent.toFixed(4)}`, ''];
  md.push('| Episode | Option | Cost US$ | Seconds | Requests | Input tok | Output tok | Asked again | Halves | Empty lines | Mean zh chars | Lines >20 chars | Failure |');
  md.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const { ep, opt, r } of all) {
    const ls = lengthStats(r.zh);
    md.push(
      `| ${ep.label} | ${opt.label} | ${r.costUsd.toFixed(4)} | ${r.seconds} | ${r.requests} | ${r.usage.input_tokens} | ${r.usage.output_tokens} | ${r.askedAgain} | ${r.askedInHalves} | ${r.empty ?? '-'} / ${r.asked} | ${ls.mean.toFixed(1)} | ${ls.over20} | ${r.failure ?? ''} |`,
    );
  }
  for (const ep of EPISODES.filter((e) => refs[e.key])) {
    const runs = all.filter((x) => x.ep.key === ep.key && x.r.zh.length).map((x) => ({ ...x.r, label: x.opt.label }));
    if (!runs.length) continue;
    const lines = refs[ep.key].cues.map((c) => speech(c.text));
    md.push('', `## ${ep.label} (${refs[ep.key].id})`, '');
    for (const i of pickSamples(lines, runs)) {
      md.push(`**${i + 1}.** ${lines[i]}`);
      for (const r of runs) md.push(`- ${r.label}: ${r.zh[i] || '(empty)'}`);
      md.push('');
    }
    const withNotes = runs.find((r) => r.notes);
    if (withNotes) {
      const n = withNotes.notes;
      md.push(`Show notes written for the "${withNotes.label}" option:`, '', `- Summary: ${n.summary}`, `- Register: ${n.register}`, `- Glossary: ${n.glossary.map((g) => `${g.en} = ${g.zh}`).join('; ')}`);
    }
  }
  await writeFile(path.join(OUT, 'samples.md'), md.join('\n'));
  log(`\nTotal US$${spent.toFixed(4)}. Written ${path.join(OUT, 'samples.md')}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
