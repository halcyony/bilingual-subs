// Checks for Chinese to English translation (v0.17-M2): one line per cue, bad
// answers asked again, Chinese left in the English refused, the shared monthly
// limit, the cache, and English to Chinese unchanged. Claude and DeepL are a
// stubbed fetch(); nothing touches the network. The Chinese lines are the ones
// test/selftest.js already uses. Run: node test/translate-en.js
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-translate-en-'));
// The chunk tests below count in chunks of 120 lines.
process.env.TRANSLATE_CHUNK_LINES = '120';
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
// Keys in a local .env must not leak in.
process.env.DEEPL_API_KEY = '';
process.env.ANTHROPIC_API_KEY = 'claude-test';
process.env.TRANSLATE_MODEL = 'claude-haiku-5-5';
delete process.env.TRANSLATE_MONTHLY_LIMIT_USD;

const SIMPLIFIED = ['你好，我们走吧。', '这个地方真的很安静。', '他说他会回来的。', '希望是一件好事。', '我们在监狱里过了很多年。'];
const TRADITIONAL = ['你好，我們走吧。', '這個地方真的很安靜。', '他說他會回來的。', '希望是一件好事。', '我們在監獄裡過了很多年。'];
const cues = (texts) => texts.map((text, k) => ({ start: k * 3000, end: k * 3000 + 2000, text }));

// Every request reports 1,000 input and 2,000 output tokens: US$0.0011.
const PER_REQUEST = (1000 * 0.1 + 2000 * 0.5) / 1e6;
const usage = { input_tokens: 1000, output_tokens: 2000 };
const requests = []; // chunk requests: { body, items }
const notesRequests = [];
const deeplRequests = [];
let change = null; // (answerLines, items) => answerLines
let deeplChange = null; // (texts) => texts
const reply = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const message = (model, json, u = usage) => reply({
  id: 'msg', type: 'message', role: 'assistant', model,
  content: [{ type: 'text', text: JSON.stringify(json) }], stop_reason: 'end_turn', stop_sequence: null, usage: u,
});
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(typeof url === 'string' ? url : url.url);
  if (u.host.endsWith('deepl.com')) {
    if (u.pathname === '/v2/usage') return reply({ character_count: 0, character_limit: 1e6 });
    const body = JSON.parse(opts.body);
    deeplRequests.push(body);
    const texts = body.text.map((t) => `${t.match(/<x n="\d+"\/>/)[0]}English ${t.match(/n="(\d+)"/)[1]}`);
    return reply({ translations: (deeplChange ? deeplChange(texts) : texts).map((text) => ({ text })) });
  }
  assert.equal(u.host, 'api.anthropic.com', `unexpected request to ${u.host}`);
  const body = JSON.parse(opts.body);
  if (body.output_config.format.schema.properties.glossary) {
    notesRequests.push(body);
    return message(body.model, { summary: 'Friends talk.', register: 'Casual.', glossary: [] }, { input_tokens: 0, output_tokens: 0 });
  }
  const content = body.messages[0].content;
  const items = JSON.parse(content.slice(content.indexOf('Translate:\n') + 'Translate:\n'.length));
  requests.push({ body, items });
  const toEnglish = 'zh' in items[0];
  const lines = items.map((it) => (toEnglish
    ? { i: it.i, zh_start: it.zh.slice(0, 4), en: `English ${it.i}` }
    : { i: it.i, en_start: it.en.split(' ').slice(0, 3).join(' '), zh: '你好' }));
  return message(body.model, { lines: change ? change(lines, items) : lines });
};

const { config } = await import('../src/config.js');
const tr = await import('../src/translate.js');
const english = (n) => Array.from({ length: n }, (_, k) => `English ${k}`);
const logs = [];
const log = (l) => logs.push(l);

let passed = 0;
const test = async (name, fn) => {
  change = null;
  deeplChange = null;
  logs.length = 0;
  requests.length = 0;
  notesRequests.length = 0;
  deeplRequests.length = 0;
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};
// A different set of lines for each test, so none is served from the cache.
const lines = (k) => SIMPLIFIED.map((t) => `${t}${k}`);

await test('one English line per cue, empty for a cue with nothing to translate', async () => {
  const input = cues([SIMPLIFIED[0], '♪', '(laughs)', `（${SIMPLIFIED[1]}）`, `${SIMPLIFIED[2]}\n${SIMPLIFIED[3]}`, '……']);
  const t = await tr.translateChineseCues(input, { title: 'A Show', log });
  assert.deepEqual(t, { lines: ['English 0', '', '', '', 'English 4', ''], engine: 'claude-haiku-5-5' });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].items[4].zh, `${SIMPLIFIED[2]} ${SIMPLIFIED[3]}`);
  assert.match(requests[0].body.system, /into English for "A Show"/);
  assert.match(requests[0].body.system, /Never merge, split or skip lines/);
  assert.equal(notesRequests.length, 1);
  assert.equal(requests[0].body.max_tokens, 16000);
});

await test('nothing to translate: no request and no spend', async () => {
  const before = await tr.monthSpend();
  assert.deepEqual(await tr.translateChineseCues(cues(['♪', '']), { log }), { lines: ['', ''], engine: null });
  assert.deepEqual(await tr.translateChineseCues([], { log }), { lines: [], engine: null });
  assert.equal(requests.length + notesRequests.length, 0);
  assert.deepEqual(await tr.monthSpend(), before);
});

await test('long input is sent in chunks and every line comes back', async () => {
  const input = cues(Array.from({ length: 250 }, (_, k) => `${SIMPLIFIED[k % 5]}${k}`));
  const t = await tr.translateChineseCues(input, { log });
  assert.deepEqual(t.lines, english(250));
  assert.equal(requests.length, 3);
});

await test('Traditional input, and a start the model copied in Simplified, are accepted', async () => {
  change = (answer, items) => answer.map((a, k) => ({ ...a, zh_start: SIMPLIFIED[k].slice(0, 4) }));
  const t = await tr.translateChineseCues(cues(TRADITIONAL), { log });
  assert.deepEqual(t.lines, english(5));
  assert.equal(requests.length, 1);
});

for (const [what, bad, why] of [
  ['a merged (missing) line', (a) => a.filter((_, k) => k !== 2), /1 line\(s\) left out, from line 3/],
  ['an empty English line', (a) => a.map((l, k) => (k === 2 ? { ...l, en: ' ' } : l)), /1 line\(s\) left out, from line 3/],
  ['a wrong number', (a) => a.map((l, k) => (k === 2 ? { ...l, i: 40 } : l)), /line 40 out of order/],
  ['the wrong line', (a) => a.map((l, k) => (k === 2 ? { ...l, zh_start: a[1].zh_start } : l)), /line 3 answered for/],
]) {
  await test(`a bad answer is asked again: ${what}`, async () => {
    let first = true;
    change = (answer) => { if (!first) return answer; first = false; return bad(answer); };
    const t = await tr.translateChineseCues(cues(lines(what)), { log });
    assert.deepEqual(t.lines, english(5));
    assert.equal(requests.length, 2);
    assert.ok(logs.some((l) => why.test(l) && /asking again/.test(l)), logs.join('\n'));
  });
}

await test('untranslated Chinese is refused and asked again', async () => {
  let first = true;
  change = (answer, items) => {
    if (!first) return answer;
    first = false;
    return answer.map((a, k) => (k === 1 ? { ...a, en: items[1].zh } : a));
  };
  const t = await tr.translateChineseCues(cues(lines('echo')), { log });
  assert.deepEqual(t.lines, english(5));
  assert.equal(requests.length, 2);
  assert.ok(logs.some((l) => /1 line\(s\) not translated, from line 2; asking again/.test(l)), logs.join('\n'));
});

await test('a line that stays Chinese is left empty, never served', async () => {
  const input = cues(Array.from({ length: 40 }, (_, k) => `${SIMPLIFIED[k % 5]}a${k}`));
  change = (answer, items) => answer.map((a, k) => (items[k].i === 3 ? { ...a, en: items[k].zh } : a));
  const t = await tr.translateChineseCues(input, { log });
  assert.deepEqual(t.lines, english(40).map((l, k) => (k === 3 ? '' : l)));
  assert.equal(requests.length, 4, 'twice whole, then two halves');
  assert.ok(logs.some((l) => /its 1 line\(s\) left without English/.test(l)), logs.join('\n'));
});

await test('an answer that stays in Chinese fails the translation and is not cached', async () => {
  change = (answer, items) => answer.map((a, k) => ({ ...a, en: items[k].zh }));
  await assert.rejects(tr.translateChineseCues(cues(lines('all')), { log }), /Claude left 5 of 5 lines untranslated/);
  change = null;
  assert.deepEqual((await tr.translateChineseCues(cues(lines('all')), { log })).lines, english(5));
});

await test('a short name inside an English line is allowed', async () => {
  const name = SIMPLIFIED[0].slice(0, 2);
  change = (answer) => answer.map((a) => ({ ...a, en: `Hello, ${name}.` }));
  const t = await tr.translateChineseCues(cues(lines('name')), { log });
  assert.deepEqual(t.lines, Array(5).fill(`Hello, ${name}.`));
  assert.equal(requests.length, 1);
});

await test('cached: no call and no cost, even over the limit; keyed by the lines, under its own name', async () => {
  const input = cues(lines('cache'));
  await tr.translateChineseCues(input, { log });
  const spent = (await tr.monthSpend()).usd;
  config.translate.monthlyLimitUsd = 0.000001;
  requests.length = 0;
  notesRequests.length = 0;
  // other timing, same lines
  const t = await tr.translateChineseCues(input.map((c) => ({ ...c, start: c.start + 500 })), { log });
  assert.deepEqual(t, { lines: english(5), engine: 'claude-haiku-5-5' });
  assert.equal(requests.length + notesRequests.length, 0);
  assert.equal((await tr.monthSpend()).usd, spent);
  const ids = readdirSync(process.env.CACHE_DIR).map((d) => JSON.parse(readFileSync(path.join(process.env.CACHE_DIR, d, 'index.json'), 'utf8')).id);
  assert.ok(ids.length && ids.every((id) => /^translate:en:v1:[0-9a-f]{40}$/.test(id)), ids.join());
  config.translate.monthlyLimitUsd = 2;
});

await test('over the limit: TRANSLATE_LIMIT and nothing is asked; one pot for both directions', async () => {
  mkdirSync(process.env.LOGS_DIR, { recursive: true });
  const d = new Date();
  const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  const spendFile = path.join(process.env.LOGS_DIR, 'spend.json');
  config.translate.monthlyLimitUsd = 2;
  writeFileSync(spendFile, JSON.stringify({ month, usd: 2, translations: 1 }));
  await assert.rejects(tr.translateChineseCues(cues(lines('limit')), { log }), { code: 'TRANSLATE_LIMIT' });
  assert.equal(requests.length + notesRequests.length, 0);
  // what English to Chinese spends counts against Chinese to English
  writeFileSync(spendFile, JSON.stringify({ month, usd: 0, translations: 0 }));
  await tr.translateCues({ hash: 'pot', cues: [{ text: 'Hello there, friend.' }] }, { log });
  assert.ok(Math.abs((await tr.monthSpend()).usd - PER_REQUEST) < 1e-9);
  config.translate.monthlyLimitUsd = PER_REQUEST;
  await assert.rejects(tr.translateChineseCues(cues(lines('limit')), { log }), { code: 'TRANSLATE_LIMIT' });
  config.translate.monthlyLimitUsd = 2;
});

await test('the estimate counts Chinese as more than a token a character', async () => {
  // 8,000 characters in 800 lines: about US$0.033 at Haiku prices (worked out
  // at 3.5 characters a token it would be about US$0.031).
  const input = cues(Array.from({ length: 800 }, () => '好'.repeat(10)));
  writeFileSync(path.join(process.env.LOGS_DIR, 'spend.json'), JSON.stringify({ month: (await tr.monthSpend()).month, usd: 0, translations: 0 }));
  config.translate.monthlyLimitUsd = 0.032;
  await assert.rejects(tr.translateChineseCues(input, { log }), (e) => {
    assert.equal(e.code, 'TRANSLATE_LIMIT');
    assert.match(e.message, /about US\$0\.0329/);
    return true;
  });
  assert.equal(requests.length, 0);
  config.translate.monthlyLimitUsd = 2;
});

await test('DeepL: Chinese to English, checked the same way; Claude takes over when it leaves Chinese', async () => {
  config.translate.deeplKey = 'deepl-test:fx';
  let t = await tr.translateChineseCues(cues(lines('deepl')), { log });
  assert.deepEqual(t, { lines: english(5), engine: 'DeepL' });
  assert.equal(deeplRequests[0].source_lang, 'ZH');
  assert.equal(deeplRequests[0].target_lang, 'EN-US');
  assert.equal(requests.length, 0);
  deeplChange = (texts) => texts.map((x) => x.replace(/English \d+/, SIMPLIFIED[0]));
  t = await tr.translateChineseCues(cues(lines('deepl-bad')), { log });
  assert.deepEqual(t, { lines: english(5), engine: 'claude-haiku-5-5' });
  assert.ok(logs.some((l) => /DeepL failed: DeepL left 5 of 5 lines untranslated/.test(l)), logs.join('\n'));
  config.translate.deeplKey = '';
});

await test('English to Chinese: prompts, request and cache key unchanged', async () => {
  const t = await tr.translateCues({ hash: 'same', cues: [{ text: 'Hello there, friend.' }] }, { title: 'A Film', log });
  assert.deepEqual(t.lines, ['你好']);
  assert.equal(notesRequests[0].system, 'You prepare notes for a subtitle translator who will translate an English TV episode or film into Simplified Chinese in separate chunks.');
  assert.equal(notesRequests[0].messages[0].content, 'Title: "A Film". The full English subtitle follows, one cue per line.\n\nHello there, friend.\n\n' +
    'Write: summary (3 sentences: setting, who is who); register (one sentence: how people speak, e.g. formal, slang, honorifics); ' +
    'glossary: every recurring personal name, place, team, dish or technical term, with the one Chinese form to use (names as usually rendered in Chinese media, or a standard transliteration). At most 40 entries.');
  assert.equal(requests[0].body.system, [
    'You translate English film and TV subtitles into Simplified Chinese for "A Film".',
    'Write natural, spoken Mandarin as a professional subtitler would: short, idiomatic, matching each speaker\'s tone.',
    'Translate every numbered line on its own, one Chinese line per English line, keeping the same numbers. Never merge, split or skip lines.',
    'A sentence often runs over two or more lines. Then translate only the words on each line, even if that leaves a fragment; never move words to the line before or after.',
    'With each line return en_start: the first three words of that English line, copied exactly.',
    'Keep names as commonly rendered in Chinese, or as is if there is no usual Chinese form. Use Chinese punctuation.',
    'Lines marked as context are only there for meaning; do not return them.',
    '',
    'Notes on the whole episode, written before translating it:',
    'About this episode: Friends talk.\nHow people speak: Casual.\nUse these Chinese forms every time:',
  ].join('\n'));
  assert.equal(requests[0].body.messages[0].content, 'Translate:\n[{"i":0,"en":"Hello there, friend."}]');
  assert.equal(JSON.stringify(requests[0].body.output_config.format.schema),
    '{"type":"object","properties":{"lines":{"type":"array","items":{"type":"object","properties":{"i":{"type":"integer"},"en_start":{"type":"string"},"zh":{"type":"string"}},"required":["i","en_start","zh"],"additionalProperties":false}}},"required":["lines"],"additionalProperties":false}');
  const ids = readdirSync(process.env.CACHE_DIR).map((d) => JSON.parse(readFileSync(path.join(process.env.CACHE_DIR, d, 'index.json'), 'utf8')).id);
  assert.ok(ids.includes('translate:zh-hans:v2:same'));
});

console.log(`\n${passed} passed`);
