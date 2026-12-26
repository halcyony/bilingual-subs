// The limit on untranslated lines is a share of the lines that have text, not
// of all cues: music and sound cues must not make room for missing lines.
// Claude and DeepL are a stubbed fetch(). Run: node test/v023-translate-share.js
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-v023-share-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
process.env.TRANSLATE_CHUNK_LINES = '10';
process.env.DEEPL_API_KEY = '';
process.env.ANTHROPIC_API_KEY = 'claude-test'; // fake
process.env.TRANSLATE_MODEL = 'claude-haiku-5-5';
process.env.TRANSLATE_MONTHLY_LIMIT_USD = '';

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'x-should-retry': 'false' } });
let chunks = 0;
let lose = () => false; // (line) => Claude fails the request holding it
let deeplEmpty = () => false;
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(typeof url === 'string' ? url : url.url);
  if (u.host.endsWith('deepl.com')) {
    if (u.pathname === '/v2/usage') return json({ character_count: 0, character_limit: 1e9 });
    return json({ translations: JSON.parse(opts.body).text.map((t) => {
      const n = Number(/n="(\d+)"/.exec(t)[1]);
      return { text: `<x n="${n}"/>${deeplEmpty(n) ? '' : `Line ${n}`}` };
    }) });
  }
  const body = JSON.parse(opts.body);
  const message = (out) => json({ id: 'm', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: JSON.stringify(out) }],
    stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } });
  if (body.output_config.format.schema.properties.glossary) return message({ summary: 'x', register: 'x', glossary: [] });
  const p = body.messages[0].content;
  const items = JSON.parse(p.slice(p.indexOf('Translate:\n') + 'Translate:\n'.length));
  chunks++;
  if (items.some((it) => lose(it.i))) return json({ type: 'error', error: { type: 'x', message: 'content filter' } }, 400);
  return message({ lines: items.map((it) => ({ i: it.i, zh_start: it.zh.slice(0, 4), en: it.zh ? `Line ${it.i}` : '' })) });
};

const { config } = await import('../src/config.js');
const tr = await import('../src/translate.js');
tr.anthropic().maxRetries = 0;
Object.assign(tr.RETRY_PAUSE, { ms: 1, busyMs: 1 });

// `count` cues, every `every`th with words, the rest a music note.
const cues = (tag, count, every) => Array.from({ length: count }, (_, i) =>
  ({ start: i * 1000, end: i * 1000 + 900, text: i % every ? '♪' : `${tag}我们今天晚上一起去看电影${i}` }));
const translate = (c) => tr.translateChineseCues(c, { log: () => {} });

// 200 cues, 50 with words. The first chunk (20 cues, 5 with words) is lost: 2.5% of the
// cues, 10% of the lines with words.
lose = (i) => i < 10;
await assert.rejects(translate(cues('甲', 200, 4)), /Claude left \d+ of 50 lines untranslated/);
console.log('ok - Claude: the share is of the lines with words');

// Everything lost: no new requests once 5% of the lines with words are gone.
lose = () => true;
chunks = 0;
await assert.rejects(translate(cues('乙', 800, 4)), /untranslated|content filter/);
assert.ok(chunks < 40, `${chunks} requests after the title had already failed`);
console.log('ok - Claude: a lost title is given up on by the same share');

config.translate.deeplKey = 'deepl-test';
config.translate.anthropicKey = '';
deeplEmpty = (n) => n < 10;
await assert.rejects(translate(cues('丙', 200, 4)), /DeepL left 3 of 50 lines untranslated/);
console.log('ok - DeepL: the share is of the lines with words');
