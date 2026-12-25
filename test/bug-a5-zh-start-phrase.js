// Bug hunt a5: Chinese to English checks zh_start (the first four characters,
// copied exactly) against its line after converting both to Simplified. The
// converter works by phrase: 乾 in 乾隆 stays 乾, alone it becomes 干; 著 in 著名
// stays, alone it becomes 着. So a start cut inside such a word never matches its
// own line: a right answer is taken for a slipped one, asked again, halved, and
// its lines are left without English. Claude is a stubbed fetch().
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-a5-zhstart-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
process.env.TRANSLATE_CHUNK_LINES = '120';
process.env.DEEPL_API_KEY = '';
process.env.ANTHROPIC_API_KEY = 'claude-test'; // fake: every request is stubbed
process.env.TRANSLATE_MODEL = 'claude-haiku-5-5';
delete process.env.TRANSLATE_MONTHLY_LIMIT_USD;

const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
let chunkRequests = 0;
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(typeof url === 'string' ? url : url.url);
  assert.equal(u.host, 'api.anthropic.com', `unexpected request to ${u.host}`);
  const body = JSON.parse(opts.body);
  let out;
  if (body.output_config.format.schema.properties.glossary) out = { summary: 'x', register: 'x', glossary: [] };
  else {
    chunkRequests++;
    const p = body.messages[0].content;
    const items = JSON.parse(p.slice(p.indexOf('Translate:\n') + 'Translate:\n'.length));
    // A perfect answer: the first four characters of each line, copied exactly.
    out = { lines: items.map((it) => ({ i: it.i, zh_start: [...it.zh].slice(0, 4).join(''), en: `English ${it.i}` })) };
  }
  return json({ id: 'm', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: JSON.stringify(out) }],
    stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } });
};

const tr = await import('../src/translate.js');
tr.RETRY_PAUSE.ms = 1; // no real pause before asking again
tr.RETRY_PAUSE.busyMs = 1;

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};

await test('a right zh_start cut inside a word the converter changes alone is accepted', async () => {
  const lines = ['我喜歡乾隆皇帝', '你們都很著名', '今天天氣很好', '我們走吧', '他在乾隆年間來過', '我明白了'];
  const cues = lines.map((text, k) => ({ start: k * 2000, end: k * 2000 + 1500, text }));
  const logs = [];
  let t = null;
  let error = null;
  try {
    t = await tr.translateChineseCues(cues, { log: (l) => logs.push(l) });
  } catch (e) {
    error = e;
  }
  assert.equal(error, null, `${error?.message}\n${logs.join('\n')}`);
  assert.deepEqual(t.lines, lines.map((_, k) => `English ${k}`), logs.join('\n'));
  assert.equal(chunkRequests, 1, `${chunkRequests} chunk requests:\n${logs.join('\n')}`);
});

console.log(`\n${passed} passed`);
