// DeepL may answer with numeric entities and single-quoted attributes.
// Stubbed fetch(). Run: node test/v023-deepl-entities.js
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-v023-entities-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
process.env.DEEPL_API_KEY = 'deepl-test'; // fake
process.env.ANTHROPIC_API_KEY = '';
process.env.TRANSLATE_MONTHLY_LIMIT_USD = '';

const answers = [
  "<x n='0'/>It&#39;s here",
  '<x n="1" />It&#x27;s &#X27;not&quot; &amp;#39; &lt;b&gt;',
  "<x n='2' />Caf&#233; &#x1F600; &#99999999;",
];
const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url) => (new URL(url).pathname === '/v2/usage'
  ? json({ character_count: 0, character_limit: 1e9 })
  : json({ translations: answers.map((text) => ({ text })) }));

const tr = await import('../src/translate.js');
const cues = ['我们走吧', '他不在这里', '你好吗'].map((text, i) => ({ start: i * 1000, end: i * 1000 + 900, text }));
const got = await tr.translateChineseCues(cues, { log: () => {} });
assert.deepEqual(got.lines, ["It's here", `It's &#X27;not" &#39; <b>`, 'Café 😀 &#99999999;']);
console.log('ok - DeepL entities and single-quoted tags are read');
