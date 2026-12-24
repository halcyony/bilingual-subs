// Checks for the show's glossary (v0.18-M2): names and terms kept from one
// episode's machine translation to the next, in both directions, and the
// language spoken in the Chinese to English prompts. Claude is a stubbed
// fetch(); nothing touches the network. Every form is made up (NAME-1,
// FORM-1). Run: node test/glossary.js
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-glossary-'));
process.env.TRANSLATE_CHUNK_LINES = '40';
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
// Keys in a local .env must not leak in.
process.env.DEEPL_API_KEY = '';
process.env.ANTHROPIC_API_KEY = 'claude-test';
process.env.TRANSLATE_MODEL = 'claude-haiku-5-5';
delete process.env.TRANSLATE_MONTHLY_LIMIT_USD;

const bodies = []; // every request body, as sent
let glossary = []; // what the notes answer with
let failNotes = false;
let onNotes = null;
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const message = (model, json) => reply({
  id: 'msg', type: 'message', role: 'assistant', model,
  content: [{ type: 'text', text: JSON.stringify(json) }], stop_reason: 'end_turn', stop_sequence: null,
  usage: { input_tokens: 10, output_tokens: 10 },
});
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(typeof url === 'string' ? url : url.url);
  assert.equal(u.host, 'api.anthropic.com', `unexpected request to ${u.host}`);
  bodies.push(opts.body);
  const body = JSON.parse(opts.body);
  if (body.output_config.format.schema.properties.glossary) {
    if (failNotes) return reply({ type: 'error', error: { type: 'invalid_request_error', message: 'no notes' } }, 400);
    const answer = typeof glossary === 'function' ? glossary(body) : glossary;
    await onNotes?.();
    return message(body.model, { summary: 'Friends talk.', register: 'Casual.', glossary: answer });
  }
  const content = body.messages[0].content;
  const items = JSON.parse(content.slice(content.indexOf('Translate:\n') + 'Translate:\n'.length));
  return message(body.model, {
    lines: items.map((it) => ('zh' in it
      ? { i: it.i, zh_start: it.zh.slice(0, 4), en: `English ${it.i}` }
      : { i: it.i, en_start: it.en.split(' ').slice(0, 3).join(' '), zh: '你好' })),
  });
};

const { translateCues, translateChineseCues } = await import('../src/translate.js');
const { loadTerms, saveTerms } = await import('../src/glossary.js');

const logs = [];
const log = (l) => logs.push(l);
const cues = (texts) => texts.map((text, k) => ({ start: k * 3000, end: k * 3000 + 2000, text }));
const english = (texts, options) =>
  translateCues({ hash: createHash('sha1').update(texts.join('\n')).digest('hex'), cues: cues(texts) }, { log, ...options });
const chinese = (texts, options) => translateChineseCues(cues(texts), { log, ...options });
const parsed = () => bodies.map((b) => JSON.parse(b));
const notesRequest = () => parsed().find((b) => b.output_config.format.schema.properties.glossary);
const chunkRequest = () => parsed().find((b) => b.output_config.format.schema.properties.lines);
const dir = path.join(DATA, 'logs', 'glossary');
const file = (show, direction = 'en-zh') => path.join(dir, `${show}.${direction}.json`);
const saved = (show, direction) => JSON.parse(readFileSync(file(show, direction), 'utf8')).terms;
const forms = (show, direction = 'en-zh') => {
  const [from, to] = direction.split('-');
  return Object.fromEntries(saved(show, direction).map((t) => [t[from], t[to]]));
};
const en = (source, target) => ({ en: source, zh: target });
const zh = (source, target) => ({ zh: source, en: target });

// SHA-1 of each request body as sent by main at e52bd16, before this change.
const PINNED = {
  en: ['e2c50b0b31783f88745227299ebfc25c3baa4e5a', '4bc850fee2db3aeadc7c05ef2350cc0b19e79cd7'],
  zh: ['aaa730a828ed2a1ad72638c7658b6d86a4479804', '7da261c816673ec290e9da67320bb1ab19dd18f0'],
};

let passed = 0;
const test = async (name, fn) => {
  bodies.length = 0;
  logs.length = 0;
  glossary = [];
  failNotes = false;
  onNotes = null;
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};

await test('without show every request body is what it was before v0.18-M2', async () => {
  // Hashes of the bodies main (e52bd16) sends for these two inputs.
  const sha = () => bodies.map((b) => createHash('sha1').update(b).digest('hex'));
  glossary = [en('PIN-1', 'FORM-1')];
  await english(['PIN-1 is here today.', 'We should go now.'], { title: 'A Show' });
  assert.deepEqual(sha(), PINNED.en);
  bodies.length = 0;
  glossary = [zh('PIN-1', 'FORM-1')];
  await chinese(['PIN-1，我们走吧。', '希望是一件好事。'], { title: 'A Show' });
  assert.deepEqual(sha(), PINNED.zh);
  assert.ok(!existsSync(dir), 'nothing is saved without a show');
});

await test('an id that is not safe is ignored', async () => {
  glossary = [en('NAME-1', 'FORM-1')];
  for (const [k, show] of ['../up', 'a/b', 'tt1.json', '', 7, 'x'.repeat(65)].entries()) {
    await english([`NAME-1 came, time ${k}.`], { show });
  }
  assert.ok(!existsSync(dir));
});

await test('the first episode saves its terms; the next one keeps those forms', async () => {
  glossary = [en('NAME-1', 'FORM-1'), en('PLACE-1', 'FORM-2')];
  await english(['NAME-1 is at PLACE-1.'], { show: 'tt0081846' });
  assert.doesNotMatch(notesRequest().messages[0].content, /earlier episodes/);
  assert.deepEqual(forms('tt0081846'), { 'NAME-1': 'FORM-1', 'PLACE-1': 'FORM-2' });

  bodies.length = 0;
  glossary = [en('name-1', 'OTHER-1'), en('NAME-2', 'FORM-3')];
  const t = await english(['name-1 met NAME-2.', 'PLACE-10 is far.'], { show: 'tt0081846' });
  assert.match(notesRequest().messages[0].content, /Already used in earlier episodes, keep these forms:\nNAME-1 = FORM-1\nPLACE-1 = FORM-2$/);
  const { system } = chunkRequest();
  assert.match(system, /NAME-1 = FORM-1/);
  assert.match(system, /NAME-2 = FORM-3/);
  assert.doesNotMatch(system, /OTHER-1/);
  assert.doesNotMatch(system, /PLACE-1 = /, 'a term not said in these lines is not sent (PLACE-10 is another)');
  assert.deepEqual(t.notes.glossary, [en('name-1', 'FORM-1'), en('NAME-2', 'FORM-3')]);
  assert.deepEqual(forms('tt0081846'), { 'NAME-1': 'FORM-1', 'PLACE-1': 'FORM-2', 'NAME-2': 'FORM-3' });
  const count = Object.fromEntries(saved('tt0081846').map((x) => [x.en, x.episodes]));
  assert.deepEqual(count, { 'NAME-1': 2, 'PLACE-1': 1, 'NAME-2': 1 });
});

await test('the same in Chinese to English, kept apart from the other direction, the cache included', async () => {
  glossary = [zh('NAME-监狱', 'FORM-1')];
  const first = await chinese(['NAME-监狱，我们走吧。'], { show: 'huayu-t1358' });
  assert.deepEqual(Object.keys(first), ['lines', 'engine']);
  assert.deepEqual(forms('huayu-t1358', 'zh-en'), { 'NAME-监狱': 'FORM-1' });
  assert.ok(!existsSync(file('huayu-t1358')));

  bodies.length = 0;
  glossary = [zh('NAME-監獄', 'OTHER-1')]; // the same term, Traditional
  await chinese(['NAME-監獄，我們走吧。'], { show: 'huayu-t1358' });
  assert.match(chunkRequest().system, /NAME-监狱 = FORM-1/);
  assert.doesNotMatch(chunkRequest().system, /OTHER-1/);
  assert.deepEqual(forms('huayu-t1358', 'zh-en'), { 'NAME-监狱': 'FORM-1' });
});

await test('a cached translation still adds its terms, and is counted once a show', async () => {
  glossary = [zh('NAME-7', 'FORM-7')];
  await chinese(['NAME-7，你好。']); // translated without a show
  bodies.length = 0;
  for (let k = 0; k < 2; k++) {
    const t = await chinese(['NAME-7，你好。'], { show: 'huayu-t2' });
    assert.deepEqual(Object.keys(t), ['lines', 'engine']);
  }
  assert.equal(bodies.length, 0);
  assert.deepEqual(saved('huayu-t2', 'zh-en').map((t) => [t.zh, t.en, t.episodes]), [['NAME-7', 'FORM-7', 1]]);
});

await test('failed notes: the saved terms still go with the chunks', async () => {
  await saveTerms('tt2', 'en', 'zh', { glossary: [en('NAME-1', 'FORM-1')], lines: ['one'] });
  failNotes = true;
  await english(['NAME-1 is back again.'], { show: 'tt2' });
  assert.match(chunkRequest().system, /Use these Chinese forms every time:\nNAME-1 = FORM-1$/);
  assert.doesNotMatch(chunkRequest().system, /About this episode/);
});

await test('a failed translation adds nothing', async () => {
  glossary = [en('NAME-1', 'FORM-1')];
  const working = globalThis.fetch;
  globalThis.fetch = async (url, opts) =>
    (JSON.parse(opts.body).output_config.format.schema.properties.glossary ? working(url, opts) : reply({ type: 'error', error: { type: 'x', message: 'down' } }, 400));
  try {
    await assert.rejects(english(['NAME-1 will not make it.'], { show: 'tt3' }));
  } finally {
    globalThis.fetch = working;
  }
  assert.ok(!existsSync(file('tt3')));
});

await test('a missing or broken file never fails a translation', async () => {
  mkdirSync(dir, { recursive: true });
  for (const [k, text] of ['not json {', 'null', '{"terms":5}', '{"terms":[null,{"en":4}]}'].entries()) {
    writeFileSync(file(`tt4${k}`), text);
    glossary = [en('NAME-1', 'FORM-1')];
    await english([`NAME-1, broken ${k}.`], { show: `tt4${k}` });
    assert.deepEqual(forms(`tt4${k}`), { 'NAME-1': 'FORM-1' });
  }
  // A file that can't be read at all (a folder in its place).
  mkdirSync(file('tt5'));
  const t = await english(['NAME-1 cannot be read.'], { show: 'tt5' });
  assert.equal(t.lines.length, 1);
  assert.ok(logs.some((l) => /glossary not saved/.test(l)));
});

await test('episodes translated at the same time lose no terms', async () => {
  await Promise.all(Array.from({ length: 8 }, (_, k) =>
    saveTerms('tt6', 'en', 'zh', { glossary: [en(`NAME-${k}`, `FORM-${k}`), en('SHARED-1', `FORM-S${k}`)], lines: [`line ${k}`] })));
  assert.equal(saved('tt6').length, 9);
  assert.equal(forms('tt6')['SHARED-1'], 'FORM-S0');
  assert.equal(saved('tt6')[0].episodes, 8);
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);

  // Two whole translations side by side.
  let waiting = 0;
  let go;
  const both = new Promise((r) => { go = r; });
  onNotes = async () => { if (++waiting === 2) go(); await both; };
  glossary = (body) => (body.messages[0].content.includes('NAME-A') ? [en('NAME-A', 'FORM-A')] : [en('NAME-B', 'FORM-B')]);
  const a = english(['NAME-A speaks.'], { show: 'tt7' });
  const b = english(['NAME-B speaks.'], { show: 'tt7' });
  await Promise.all([a, b]);
  assert.equal(saved('tt7').length, 2);
});

await test('at most 150 terms are kept: the least used go first, oldest first', async () => {
  const many = (from, n) => Array.from({ length: n }, (_, k) => en(`T-${from + k}`, `F-${from + k}`));
  const realNow = Date.now;
  let now = 1000;
  Date.now = () => now;
  try {
    await saveTerms('tt8', 'en', 'zh', { glossary: many(0, 100), lines: ['first'] });
    now = 2000;
    // T-0 is said again, so it is used twice; then 100 new ones.
    await saveTerms('tt8', 'en', 'zh', { glossary: many(100, 100), lines: ['T-0 again'] });
  } finally {
    Date.now = realNow;
  }
  const kept = new Set(saved('tt8').map((t) => t.en));
  assert.equal(kept.size, 150);
  assert.ok(kept.has('T-0'), 'used twice');
  assert.equal(many(100, 100).filter((t) => kept.has(t.en)).length, 100, 'the newer ones stay');
  assert.equal((await loadTerms('tt8', 'en', 'zh'))[0].en, 'T-0');
});

await test('at most 60 saved terms go with the chunks, the most used first', async () => {
  const many = Array.from({ length: 70 }, (_, k) => en(`T-${k}`, `F-${k}`));
  await saveTerms('tt9', 'en', 'zh', { glossary: many, lines: ['one'] });
  await saveTerms('tt9', 'en', 'zh', { glossary: [], lines: ['T-69 again'] });
  await english([many.map((t) => t.en).join(', ')], { show: 'tt9' });
  const sent = chunkRequest().system.split('\n').filter((l) => / = F-/.test(l));
  assert.equal(sent.length, 60);
  assert.equal(sent[0], 'T-69 = F-69');
});

await test('spoken says how names are written; without it the prompts are as before', async () => {
  const run = async (spoken, k) => {
    bodies.length = 0;
    await chinese([`你好，我们走吧。${k}`], { spoken });
    return [notesRequest().messages[0].content, chunkRequest().system];
  };
  for (const text of await run('cantonese', 1)) {
    assert.match(text, /Hong Kong drama/);
    assert.match(text, /usual Hong Kong \(Cantonese\) spelling, or the character's known English name/);
    assert.doesNotMatch(text, /pinyin/);
  }
  for (const text of await run('mandarin', 2)) {
    assert.match(text, /names in pinyin/i);
    assert.doesNotMatch(text, /Hong Kong|romanization/);
  }
  for (const [k, spoken] of [null, undefined, 'other'].entries()) {
    for (const text of await run(spoken, 3 + k)) {
      assert.match(text, /pinyin or Cantonese romanization/);
      assert.doesNotMatch(text, /Hong Kong/);
    }
  }
});

await test('Chinese to English: a form still in Chinese, or for one character, is not sent or saved', async () => {
  const good = zh('NAME-好', 'FORM-1');
  const bad = [zh('NAME-坏', 'FORM-坏'), zh('王', 'FORM-2'), zh('𠀋', 'FORM-3')]; // the last is one character, two code units
  glossary = [good, ...bad];
  await chinese(['NAME-好，NAME-坏，王，𠀋。'], { title: 'no show' });
  assert.match(chunkRequest().system, /NAME-好 = FORM-1/);
  assert.doesNotMatch(chunkRequest().system, /= FORM-坏|= FORM-2|= FORM-3/);

  bodies.length = 0;
  await chinese(['NAME-好，NAME-坏，王，𠀋！'], { show: 'huayu-bad' });
  assert.doesNotMatch(chunkRequest().system, /= FORM-坏|= FORM-2|= FORM-3/);
  assert.deepEqual(forms('huayu-bad', 'zh-en'), { 'NAME-好': 'FORM-1' });
  await saveTerms('huayu-bad2', 'zh', 'en', { glossary: bad, lines: ['one'] });
  assert.ok(!existsSync(file('huayu-bad2', 'zh-en')));

  // One saved before this rule is not sent, and a good form takes its place.
  writeFileSync(file('huayu-old', 'zh-en'), JSON.stringify({ terms: [{ zh: 'NAME-坏', en: 'FORM-坏', episodes: 3, last: 1 }], seen: [] }));
  assert.deepEqual(await loadTerms('huayu-old', 'zh', 'en'), []);
  bodies.length = 0;
  glossary = [zh('NAME-坏', 'FORM-9')];
  await chinese(['NAME-坏，又来了。'], { show: 'huayu-old' });
  assert.doesNotMatch(notesRequest().messages[0].content, /FORM-坏/);
  assert.deepEqual(forms('huayu-old', 'zh-en'), { 'NAME-坏': 'FORM-9' });
  // The old entry is set aside in the file, once, not thrown away.
  const aside = () => JSON.parse(readFileSync(file('huayu-old', 'zh-en'), 'utf8')).setAside;
  assert.deepEqual(aside(), [{ zh: 'NAME-坏', en: 'FORM-坏', episodes: 3, last: 1 }]);
  await saveTerms('huayu-old', 'zh', 'en', { glossary: [good], lines: ['another episode'] });
  assert.equal(aside().length, 1);

  // English to Chinese keeps its forms as before.
  await saveTerms('tt-en', 'en', 'zh', { glossary: [en('X', '字')], lines: ['one'] });
  assert.deepEqual(forms('tt-en'), { X: '字' });
});

await test('two later episodes that agree on another form replace the saved one', async () => {
  const show = 'tt-other';
  const episode = async (form, k) => {
    bodies.length = 0;
    glossary = [en('NAME-1', form)];
    return english([`NAME-1 in episode ${k}.`], { show });
  };
  await episode('WRONG-1', 1);
  await episode('RIGHT-1', 2);
  assert.match(chunkRequest().system, /NAME-1 = WRONG-1/);
  await episode('RIGHT-1', 2); // the same episode again, from the cache
  await saveTerms(show, 'en', 'zh', { glossary: [en('NAME-1', 'RIGHT-1')], lines: ['NAME-1 in episode 2.'] });
  assert.deepEqual(forms(show), { 'NAME-1': 'WRONG-1' }, 'one episode is not two');
  await episode('THIRD-1', 3);
  await episode('WRONG-1', 4);
  assert.deepEqual(forms(show), { 'NAME-1': 'WRONG-1' }, 'different forms do not add up');
  const fifth = await episode('RIGHT-1', 5);
  assert.deepEqual(fifth.notes.glossary, [en('NAME-1', 'WRONG-1')], 'this episode was still translated with the saved form');
  assert.deepEqual(forms(show), { 'NAME-1': 'RIGHT-1' });
  assert.equal(saved(show)[0].other, undefined);
  await episode('RIGHT-1', 6);
  assert.match(chunkRequest().system, /NAME-1 = RIGHT-1/);
  await episode('WRONG-1', 1); // an old episode from the cache takes nothing back
  await episode('WRONG-1', 4);
  assert.deepEqual(forms(show), { 'NAME-1': 'RIGHT-1' });
  assert.equal(saved(show)[0].other, undefined);
});

console.log(`${passed} glossary tests passed`);
