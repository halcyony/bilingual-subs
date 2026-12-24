// The size of a translation chunk when nothing is set (v0.17.2): 40 lines, an
// output limit in proportion, and as many at once as fit in 80,000 tokens.
// Claude is a stubbed fetch(); nothing touches the network. Run: node test/chunks.js
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-chunks-'));
delete process.env.TRANSLATE_CHUNK_LINES;
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
process.env.DEEPL_API_KEY = '';
process.env.ANTHROPIC_API_KEY = 'claude-test';
process.env.TRANSLATE_MODEL = 'claude-haiku-5-5';
process.env.TRANSLATE_MONTHLY_LIMIT_USD = '';

const sizes = [];
const limits = new Set();
let running = 0;
let peak = 0;
globalThis.fetch = async (url, opts) => {
  const body = JSON.parse(opts.body);
  const notes = Boolean(body.output_config.format.schema.properties.glossary);
  let json = { summary: 's', register: 'r', glossary: [] };
  if (!notes) {
    const content = body.messages[0].content;
    const items = JSON.parse(content.slice(content.indexOf('Translate:\n') + 'Translate:\n'.length));
    sizes.push(items.length);
    limits.add(body.max_tokens);
    peak = Math.max(peak, ++running);
    await new Promise((r) => setTimeout(r, 20));
    running--;
    json = { lines: items.map((it) => ({ i: it.i, en_start: it.en.split(' ').slice(0, 3).join(' '), zh: `第${it.i}行` })) };
  }
  return new Response(JSON.stringify({
    id: 'msg', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: JSON.stringify(json) }],
    stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
};

const { translateCues } = await import('../src/translate.js');
const cues = Array.from({ length: 1000 }, (_, k) => ({ start: k * 3000, end: k * 3000 + 2000, text: `This is line ${k}.` }));
const { lines } = await translateCues({ cues }, { log: () => {} });
assert.deepEqual(lines, cues.map((_, k) => `第${k}行`));
assert.deepEqual(sizes, Array(25).fill(40));
assert.deepEqual([...limits], [5333]);
assert.equal(peak, 15);
assert.ok(peak * 5333 <= 80000);
console.log('ok - 1,000 lines: 25 chunks of 40, 15 at once, in order');

for (const [v, want] of [['', 40], ['60', 60], ['5', 20], ['500', 120]]) {
  process.env.TRANSLATE_CHUNK_LINES = v;
  const { config } = await import(`../src/config.js?chunks=${v}`);
  assert.equal(config.translate.chunkLines, want, `TRANSLATE_CHUNK_LINES=${v}`);
}
console.log('ok - the setting is kept between 20 and 120');
