// Checks for the monthly spending cap on machine translation: the spend is
// counted from each answer's usage, kept in logs/spend.json across restarts,
// reset each month, and no translator is asked once the cap would be passed.
// Claude is a stubbed fetch(); nothing touches the network. Run: node test/spend.js
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-spend-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
// Keys in a local .env must not leak in.
process.env.DEEPL_API_KEY = '';
process.env.ANTHROPIC_API_KEY = 'claude-test';
process.env.TRANSLATE_MODEL = 'claude-haiku-5-5';
delete process.env.TRANSLATE_MONTHLY_LIMIT_USD;

// Every Claude request reports 1,000 input and 2,000 output tokens: at Haiku
// 5.5 prices (0.10 / 0.50 US$ per million) that is US$0.0011 a request.
const PER_REQUEST = (1000 * 0.1 + 2000 * 0.5) / 1e6;
let claudeCalls = 0; // chunk requests
// The show notes request (v0.9-M15), once per translation: counted apart, and
// reporting no tokens unless a test sets notesUsage, so the totals above are
// the chunks' alone.
let notesCalls = 0;
let notesUsage = { input_tokens: 0, output_tokens: 0 };
const NOTES = { summary: 'Friends talk.', register: 'Casual.', glossary: [{ en: 'Home', zh: '家' }] };
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(typeof url === 'string' ? url : url.url);
  assert.equal(u.host, 'api.anthropic.com', `unexpected request to ${u.host}`);
  const body = JSON.parse(opts.body);
  if (body.output_config?.format?.schema?.properties?.glossary) {
    notesCalls++;
    return new Response(JSON.stringify({
      id: 'msg_notes', type: 'message', role: 'assistant', model: body.model,
      content: [{ type: 'text', text: JSON.stringify(NOTES) }],
      stop_reason: 'end_turn', stop_sequence: null, usage: notesUsage,
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  claudeCalls++;
  const prompt = body.messages[0].content;
  const items = JSON.parse(prompt.slice(prompt.indexOf('Translate:\n') + 'Translate:\n'.length));
  const lines = items.map((it) => ({ i: it.i, en_start: it.en.split(' ').slice(0, 3).join(' '), zh: `中文${it.i}` }));
  return new Response(JSON.stringify({
    id: 'msg_test', type: 'message', role: 'assistant', model: body.model,
    content: [{ type: 'text', text: JSON.stringify({ lines }) }],
    stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 2000 },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
};

const { config } = await import('../src/config.js');
const tr = await import('../src/translate.js');
const spendFile = path.join(process.env.LOGS_DIR, 'spend.json');
const thisMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const ref = (hash) => ({ hash, cues: ['Hello there, friend.', 'Where are you going?', 'Home, I think.'].map((text) => ({ text })) });
const quiet = () => {};
const near = (a, b) => Math.abs(a - b) < 1e-9;

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};

await test('TRANSLATE_MONTHLY_LIMIT_USD: default 2, 0 is 0, empty is no limit, a typo is 0', async () => {
  const load = async (v) => {
    if (v === undefined) delete process.env.TRANSLATE_MONTHLY_LIMIT_USD; else process.env.TRANSLATE_MONTHLY_LIMIT_USD = v;
    const { config: c } = await import(`../src/config.js?${Math.random()}`);
    return c.translate.monthlyLimitUsd;
  };
  assert.equal(await load(undefined), 2);
  assert.equal(await load('0'), 0);
  assert.equal(await load(''), null);
  assert.equal(await load('0.5'), 0.5);
  assert.equal(await load('two'), 0);
  delete process.env.TRANSLATE_MONTHLY_LIMIT_USD;
});

await test('the spend adds up across translations and is kept in logs/spend.json', async () => {
  config.translate.monthlyLimitUsd = 2;
  await tr.translateCues(ref('a'), { log: quiet });
  await tr.translateCues(ref('b'), { log: quiet });
  assert.equal(claudeCalls, 2);
  const s = await tr.monthSpend();
  assert.equal(s.month, thisMonth());
  assert.ok(near(s.usd, 2 * PER_REQUEST), `spent ${s.usd}`);
  assert.equal(s.translations, 2);
  const saved = JSON.parse(readFileSync(spendFile, 'utf8'));
  assert.ok(near(saved.usd, 2 * PER_REQUEST));
  // A cached translation costs nothing.
  await tr.translateCues(ref('a'), { log: quiet });
  assert.equal(claudeCalls, 2);
  assert.ok(near((await tr.monthSpend()).usd, 2 * PER_REQUEST));
});

await test('the spend survives a restart and keeps adding up', async () => {
  const restarted = await import(`../src/translate.js?restart=${Math.random()}`);
  const s = await restarted.monthSpend();
  assert.ok(near(s.usd, 2 * PER_REQUEST), `after restart: ${s.usd}`);
  await restarted.translateCues(ref('c'), { log: quiet });
  const after = await restarted.monthSpend();
  assert.ok(near(after.usd, 3 * PER_REQUEST), `after a third: ${after.usd}`);
  assert.equal(after.translations, 3);
});

await test('at the limit no translator is asked; the error says the limit was reached', async () => {
  config.translate.monthlyLimitUsd = 3 * PER_REQUEST; // exactly what is spent: the next one would pass it
  const before = claudeCalls;
  const logs = [];
  await assert.rejects(tr.translateCues(ref('d'), { log: (l) => logs.push(l) }), (e) => {
    assert.equal(e.code, 'TRANSLATE_LIMIT');
    assert.ok(e.message.includes(tr.LIMIT_REACHED), e.message);
    return true;
  });
  assert.equal(claudeCalls, before, 'Claude is not asked');
  assert.ok(near((await tr.monthSpend()).usd, 3 * PER_REQUEST), 'nothing added');
  // A translation already made is still served: it costs nothing.
  const t = await tr.translateCues(ref('a'), { log: quiet });
  assert.equal(t.lines[0], '中文0');
  assert.equal(claudeCalls, before);
});

await test('a limit of 0 means no translation at all', async () => {
  config.translate.monthlyLimitUsd = 0;
  assert.equal(tr.translationConfigured(), false, 'treated like having no key');
  const before = claudeCalls;
  await assert.rejects(tr.translateCues(ref('e'), { log: quiet }), { code: 'TRANSLATE_LIMIT' });
  assert.equal(claudeCalls, before);
  config.translate.monthlyLimitUsd = 2;
  assert.equal(tr.translationConfigured(), true);
});

await test('an empty limit means no limit', async () => {
  config.translate.monthlyLimitUsd = null;
  writeFileSync(spendFile, JSON.stringify({ month: thisMonth(), usd: 1000, translations: 9 }));
  const before = claudeCalls;
  await tr.translateCues(ref('f'), { log: quiet });
  assert.equal(claudeCalls, before + 1, 'translated although US$1000 is spent');
  assert.ok(near((await tr.monthSpend()).usd, 1000 + PER_REQUEST), 'still counted');
});

await test('a new month starts the total again from 0', async () => {
  config.translate.monthlyLimitUsd = 2;
  mkdirSync(process.env.LOGS_DIR, { recursive: true });
  writeFileSync(spendFile, JSON.stringify({ month: '2020-01', usd: 5, translations: 40 }));
  assert.deepEqual(await tr.monthSpend(), { month: thisMonth(), usd: 0, translations: 0 });
  const before = claudeCalls;
  await tr.translateCues(ref('g'), { log: quiet }); // last month's US$5 does not count against the US$2
  assert.equal(claudeCalls, before + 1);
  const saved = JSON.parse(readFileSync(spendFile, 'utf8'));
  assert.equal(saved.month, thisMonth());
  assert.ok(near(saved.usd, PER_REQUEST));
  assert.equal(saved.translations, 1);
});

await test('the show notes request is counted in the spend, and in the estimate before translating', async () => {
  config.translate.monthlyLimitUsd = 2;
  notesUsage = { input_tokens: 1000, output_tokens: 2000 };
  const spent = (await tr.monthSpend()).usd;
  const before = { chunks: claudeCalls, notes: notesCalls };
  await tr.translateCues(ref('h'), { log: quiet });
  assert.equal(notesCalls, before.notes + 1, 'one notes request');
  assert.equal(claudeCalls, before.chunks + 1, 'one chunk');
  assert.ok(near((await tr.monthSpend()).usd, spent + 2 * PER_REQUEST), 'the notes request and the chunk are both counted');
  // A cached translation pays for neither.
  await tr.translateCues(ref('h'), { log: quiet });
  assert.equal(notesCalls, before.notes + 1);
  // The estimate counts the notes request (about 6,000 tokens of answer, so
  // about US$0.003 at Haiku prices): with US$0.002 left, nothing is asked.
  config.translate.monthlyLimitUsd = (await tr.monthSpend()).usd + 0.002;
  const asked = { chunks: claudeCalls, notes: notesCalls };
  await assert.rejects(tr.translateCues(ref('i'), { log: quiet }), { code: 'TRANSLATE_LIMIT' });
  assert.deepEqual({ chunks: claudeCalls, notes: notesCalls }, asked, 'neither request is made');
  notesUsage = { input_tokens: 0, output_tokens: 0 };
  config.translate.monthlyLimitUsd = 2;
});

console.log(`\n${passed} passed`);
