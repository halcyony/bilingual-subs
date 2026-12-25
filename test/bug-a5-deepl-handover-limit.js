// Bug hunt a5: when DeepL fails after it was paid (here: Chinese to English,
// DeepL leaves the lines in Chinese, so checkDeepl throws after every batch was
// billed) Claude takes over with no new look at the monthly limit. The check
// before translating counted only the dearer engine, so DeepL's spend plus
// Claude's whole estimate can pass the limit.
// DeepL and Claude are a stubbed fetch(); nothing touches the network.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-a5-handover-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
process.env.TRANSLATE_CHUNK_LINES = '120';
process.env.DEEPL_API_KEY = 'deepl-test'; // fake, a paid key (no :fx): every request is stubbed
process.env.ANTHROPIC_API_KEY = 'claude-test'; // fake
process.env.TRANSLATE_MODEL = 'claude-haiku-5-5';
delete process.env.TRANSLATE_MONTHLY_LIMIT_USD;

const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
let claudeCalls = 0;
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(typeof url === 'string' ? url : url.url);
  if (u.host.endsWith('deepl.com')) {
    if (u.pathname === '/v2/usage') return json({ character_count: 0, character_limit: 1e9 });
    // The text comes back as sent: still Chinese.
    return json({ translations: JSON.parse(opts.body).text.map((text) => ({ text })) });
  }
  assert.equal(u.host, 'api.anthropic.com', `unexpected request to ${u.host}`);
  claudeCalls++;
  const body = JSON.parse(opts.body);
  const isNotes = body.output_config.format.schema.properties.glossary;
  let out;
  if (isNotes) out = { summary: 'x', register: 'x', glossary: [] };
  else {
    const p = body.messages[0].content;
    const items = JSON.parse(p.slice(p.indexOf('Translate:\n') + 'Translate:\n'.length));
    out = { lines: items.map((it) => ({ i: it.i, zh_start: it.zh.slice(0, 4), en: `English ${it.i}` })) };
  }
  return json({ id: 'm', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: JSON.stringify(out) }],
    stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } });
};

const { config } = await import('../src/config.js');
const tr = await import('../src/translate.js');

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};

await test('Claude does not take over from a paid-for DeepL when the two together would pass the limit', async () => {
  // 40 lines of 50 Chinese characters: DeepL about US$0.055, Claude's estimate
  // about US$0.0045 (Haiku), so the check before translating counts DeepL's.
  const line = (k) => `${'我们今天晚上一起去看电影好不好'.repeat(3)}第${String(k).padStart(2, '0')}`;
  const cues = Array.from({ length: 40 }, (_, k) => ({ start: k * 1000, end: k * 1000 + 900, text: line(k) }));
  const chars = cues.reduce((n, c) => n + c.text.length, 0);
  const deeplUsd = (chars * config.translate.deeplUsdPerMillionChars) / 1e6;
  config.translate.monthlyLimitUsd = deeplUsd + 0.001; // room for DeepL, not for DeepL and Claude
  const logs = [];
  let result = null;
  let error = null;
  try {
    result = await tr.translateChineseCues(cues, { log: (l) => logs.push(l) });
  } catch (e) {
    error = e;
  }
  const spent = (await tr.monthSpend()).usd;
  assert.ok(Math.abs(spent - deeplUsd) < 1e-9, `DeepL was paid: ${spent}`);
  assert.equal(claudeCalls, 0, `Claude asked ${claudeCalls} time(s) (engine ${result?.engine}) with US$${spent.toFixed(4)} of US$${config.translate.monthlyLimitUsd.toFixed(4)} spent`);
  assert.equal(error?.code, 'TRANSLATE_LIMIT', `error: ${error?.message}`);
});

console.log(`\n${passed} passed`);
