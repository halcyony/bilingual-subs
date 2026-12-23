// Checks for one Chinese name per character (src/characters.js). Claude,
// Cinemeta and OpenSubtitles are a stubbed fetch(); nothing touches the
// network. Run: node test/characters.js
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-characters-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = '';
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
process.env.OPENSUBTITLES_API_KEY = 'test';
for (const k of ['SUBDL_API_KEY', 'ASSRT_TOKEN', 'WYZIE_API_KEY', 'SUBSOURCE_API_KEY', 'ZHSUB_URL', 'DEEPL_API_KEY', 'CONSISTENT_NAMES', 'CLEAN_LINES']) process.env[k] = '';
process.env.ANTHROPIC_API_KEY = 'claude-test';
process.env.TRANSLATE_MODEL = 'claude-haiku-5-5';
delete process.env.TRANSLATE_MONTHLY_LIMIT_USD;

// Stand-in Chinese forms: characters by code point, not words.
const han = (at, n = 2) => String.fromCodePoint(...Array.from({ length: n }, (_, k) => at + k));
const [ANNA, BEN, CARL] = [han(0x5200), han(0x5300), han(0x5400)];
const [ANNA2, BEN2, CARL2] = [han(0x5500), han(0x5600), han(0x5700)];
const COMMON = han(0x5800); // in every line: a word, not a name
const filler = (i) => han(0x6000 + i * 4, 3);

let reply; // (pairs) => the names Claude "answers"
let hang = false;
let requests = [];
let download = null; // set by the pipeline check
let translated; // (lines) => Claude's translation of them
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(typeof url === 'string' ? url : url.url);
  if (u.host !== 'api.anthropic.com') {
    assert.ok(download, `unexpected request to ${u.host}`);
    return download(u, opts);
  }
  const body = JSON.parse(opts.body);
  const asked = body.output_config.format.schema.properties;
  if (asked.names) requests.push(body);
  if (hang) return new Promise(() => {});
  const content = body.messages[0].content;
  const answer = asked.names ? { names: reply(JSON.parse(content)) }
    : asked.glossary ? { summary: 'x', register: 'x', glossary: [] }
      : { lines: translated(JSON.parse(content.slice(content.indexOf('Translate:\n') + 11))) };
  return json({
    id: 'msg', type: 'message', role: 'assistant', model: body.model,
    content: [{ type: 'text', text: JSON.stringify(answer) }],
    stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 4000, output_tokens: 200 },
  });
};

const { config } = await import('../src/config.js');
const { consistentNames, samplePairs, nameCandidates, queued } = await import('../src/characters.js');
const { monthSpend } = await import('../src/translate.js');
const { OPTIONS } = await import('../src/settings.js');

const dir = path.join(config.logsDir, 'characters');
const glossaryOf = (id) => JSON.parse(readFileSync(path.join(dir, `${id}.json`), 'utf8'));
const logs = [];
const go = (cues, id, extra = {}) => consistentNames(cues, { imdbId: id, season: 1, episode: 1, log: (l) => logs.push(l), ...extra });

// An episode in which each character is named in three lines.
const cuesFor = (forms, salt = 0) => {
  const lines = [];
  for (const [name, zh] of Object.entries(forms)) {
    for (let k = 0; k < 3; k++) lines.push({ en: `I saw ${name} there, take ${k + salt}.`, zh: `${filler(lines.length)}${zh}` });
  }
  for (let k = 0; k < 6; k++) lines.push({ en: `nothing happens here ${k + salt}.`, zh: filler(100 + k) });
  return lines.map((l, i) => ({ start: i * 3000, end: i * 3000 + 2000, text: `${l.zh}\n${l.en}` }));
};
const answerOf = (forms) => () => Object.entries(forms).map(([en, zh]) => ({ en, zh: [].concat(zh) }));
const text = (cues) => cues.map((c) => c.text).join('\n');

const FIRST = { Anna: ANNA, Ben: BEN, Carl: CARL };
const SECOND = { Anna: ANNA2, Ben: BEN2, Carl: CARL2 };

let passed = 0;
const test = async (name, fn) => {
  requests = [];
  hang = false;
  config.translate.monthlyLimitUsd = 2;
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};

await test('name candidates: capitals inside a sentence only', () => {
  const cue = (en) => ({ text: `${filler(0)}\n${en}` });
  assert.deepEqual(nameCandidates([cue('Hello. There he is.'), cue('I think Dana\'s on Monday, and I\'m late.'), cue('- Wait! - Mr. Evans is here.'), cue('Then we left.')]).sort(), ['Dana', 'Evans']);
});

await test('two episodes: the second gets the names of the first', async () => {
  reply = answerOf(FIRST);
  const one = cuesFor(FIRST);
  assert.deepEqual(await go(one, 'tt1000001'), one);
  reply = answerOf(SECOND);
  const out = await go(cuesFor(SECOND, 10), 'tt1000001', { episode: 2 });
  assert.equal(text(out), text(cuesFor(FIRST, 10)));
  assert.equal(requests.length, 2);
  assert.equal(requests[0].max_tokens, 600);
  assert.equal(requests[0].temperature, 0);
  const g = glossaryOf('tt1000001').names.Anna;
  assert.equal(g.zh, ANNA);
  assert.deepEqual(g.other, [ANNA2]);
  assert.ok((await monthSpend()).usd > 0, 'counted in logs/spend.json');
});

await test('within one film the most used form is taken, only in lines with the name', async () => {
  const cues = cuesFor(FIRST);
  for (const i of [9, 10]) cues.splice(i, 0, { start: 0, end: 1, text: `${filler(50 + i)}${ANNA2}\nWhere is Anna now?` });
  cues.push({ start: 90000, end: 91000, text: `${ANNA2}\nsomething else entirely.` });
  reply = answerOf({ ...FIRST, Anna: [ANNA2, ANNA] });
  const out = await go(cues, 'tt1000002', { episode: null });
  assert.equal(glossaryOf('tt1000002').names.Anna.zh, ANNA);
  assert.ok(out[9].text.startsWith(`${filler(59)}${ANNA}\n`));
  assert.equal(out.at(-1).text, `${ANNA2}\nsomething else entirely.`, 'no name in the English: left');
});

await test('unchanged cues are not asked again, and get the same result', async () => {
  reply = answerOf(SECOND);
  const out = await go(cuesFor(SECOND, 10), 'tt1000001', { episode: 2 });
  assert.equal(requests.length, 0);
  assert.ok(out[0].text.includes(ANNA));
});

await test('ask: false (prefetch, background, self-check) makes no request but uses known names', async () => {
  const out = await go(cuesFor(SECOND, 20), 'tt1000001', { episode: 3, ask: false });
  assert.equal(requests.length, 0);
  assert.ok(out[0].text.includes(ANNA), 'a form seen before is replaced');
  const none = cuesFor(SECOND, 30);
  assert.deepEqual(await go(none, 'tt1000003', { ask: false }), none);
});

await test('invented, foreign, over-long, common-word and once-only forms change nothing', async () => {
  reply = answerOf(FIRST);
  await go(cuesFor(FIRST), 'tt1000004');
  const cues = cuesFor(SECOND, 10).map((c) => ({ ...c, text: `${COMMON}${c.text}` }));
  reply = () => [
    { en: 'Anna', zh: [han(0x7000), 'Annie', han(0x5200, 9), han(0x5200, 1), COMMON] },
    { en: 'Zed', zh: [BEN2] },
    { en: 'Carl', zh: [filler(6)] }, // one line only
  ];
  assert.deepEqual(await go(cues, 'tt1000004', { episode: 2 }), cues);
  assert.deepEqual(Object.keys(glossaryOf('tt1000004').names).sort(), ['Anna', 'Ben', 'Carl']);
  assert.deepEqual(glossaryOf('tt1000004').names.Anna.other, []);
});

await test('an answer not in the asked form changes nothing', async () => {
  reply = () => [{ en: 'Anna', zh: 'x' }];
  const cues = cuesFor(FIRST);
  assert.deepEqual(await go(cues, 'tt1000005'), cues);
});

await test('a form two characters share is never replaced', async () => {
  reply = answerOf(FIRST);
  await go(cuesFor(FIRST), 'tt1000006');
  const forms = { Anna: ANNA2, Ben: ANNA2, Carl: CARL2 };
  reply = answerOf(forms);
  const out = await go(cuesFor(forms, 10), 'tt1000006', { episode: 2 });
  assert.equal(out.filter((c) => c.text.includes(ANNA2)).length, 6);
  assert.equal(out.filter((c) => c.text.includes(CARL)).length, 3, 'the others still are');
});

await test('a form inside a longer name is left', async () => {
  const long = `${BEN2}${han(0x5900)}`; // Carl's chosen name holds Ben's other form
  reply = answerOf({ Anna: ANNA, Ben: BEN, Carl: long });
  await go(cuesFor({ Anna: ANNA, Ben: BEN, Carl: long }), 'tt1000007');
  const cues = cuesFor(SECOND, 10);
  cues[3] = { ...cues[3], text: `${long}${BEN2}\nI saw Ben with Carl.` };
  reply = answerOf(SECOND);
  const out = await go(cues, 'tt1000007', { episode: 2 });
  assert.ok(out[3].text.startsWith(`${long}${BEN}\n`), out[3].text);
});

await test('a human file wins over a machine translation', async () => {
  reply = answerOf(SECOND);
  await go(cuesFor(SECOND), 'tt1000008', { human: false });
  reply = answerOf(FIRST);
  await go(cuesFor(FIRST, 10), 'tt1000008', { episode: 2 });
  assert.equal(glossaryOf('tt1000008').names.Anna.zh, ANNA);
  const out = await go(cuesFor(SECOND, 20), 'tt1000008', { episode: 3, human: false, ask: false });
  assert.ok(out[0].text.includes(ANNA));
});

await test('fewer than 3 names: no request', async () => {
  const cues = cuesFor({ Anna: ANNA, Ben: BEN });
  assert.deepEqual(await go(cues, 'tt1000009'), cues);
  assert.equal(requests.length, 0);
});

await test('the monthly limit: no request', async () => {
  for (const limit of [0, 0.000001]) {
    config.translate.monthlyLimitUsd = limit;
    const cues = cuesFor(FIRST);
    assert.deepEqual(await go(cues, 'tt1000010'), cues);
  }
  assert.equal(requests.length, 0);
});

await test('a slow request: the cues go out unchanged, its estimate is counted', async () => {
  hang = true;
  const before = (await monthSpend()).usd;
  const cues = cuesFor(FIRST);
  const at = Date.now();
  assert.deepEqual(await go(cues, 'tt1000011', { timeoutMs: 100 }), cues);
  assert.ok(Date.now() - at < 2000);
  assert.ok((await monthSpend()).usd > before);
  assert.ok(logs.some((l) => l.includes('no answer within')));
});

await test('turned off, no key, or a broken glossary: unchanged', async () => {
  const cues = cuesFor(SECOND, 40);
  config.consistentNames = false;
  assert.deepEqual(await go(cues, 'tt1000001', { episode: 4 }), cues);
  config.consistentNames = true;
  const key = config.translate.anthropicKey;
  config.translate.anthropicKey = '';
  assert.deepEqual(await go(cues, 'tt1000012'), cues);
  config.translate.anthropicKey = key;
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'tt1000013.json'), '{broken');
  assert.deepEqual(await go(cues, 'tt1000013'), cues);
  assert.equal(readFileSync(path.join(dir, 'tt1000013.json'), 'utf8'), '{broken');
  assert.equal(requests.length, 0);
});

await test('the pairs sent stay within the limits and cover every name', () => {
  const names = Array.from({ length: 30 }, (_, i) => `Na${String.fromCharCode(97 + (i % 26))}${'x'.repeat(Math.floor(i / 26))}`);
  const cues = Array.from({ length: 900 }, (_, i) => ({ text: `${filler(i)}${filler(i)}\nI told ${names[i % 30]} about it yesterday, number ${i}.` }));
  const { pairs } = samplePairs(cues);
  assert.ok(pairs.length <= 150 && pairs.length > 100, `${pairs.length}`);
  assert.ok(JSON.stringify(pairs).length / 3.5 < 6000);
  for (const n of names) assert.ok(pairs.filter(([en]) => en.includes(`${n} `)).length >= 2, n);
});

await test('the setting is on by default', () => {
  assert.equal(config.consistentNames, true);
  assert.ok(OPTIONS.some((o) => o.key === 'consistentNames' && o.kind === 'bool'));
});

await test('nothing is kept in memory once the work on a show is done', async () => {
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(queued(), 0);
});

await test('the pipeline makes names consistent, and translate: false never asks', async () => {
  const { toSrt } = await import('../src/subtitle.js');
  const { run } = await import('../src/pipeline.js');
  const names = ['Anna', 'Ben', 'Carl'];
  const episode = (n) => Array.from({ length: 60 }, (_, i) => ({ start: 5000 + i * 4000, end: 6500 + i * 4000 + (i % 7) * 200, text: `We saw ${names[i % 3]} in line ${i} of part ${n}.` }));
  // Common characters from encoding.js's list, so the file passes as Chinese.
  const { COMMON } = await import('../src/encoding.js');
  const usual = [...COMMON].slice(0, 8).join('');
  let forms = [ANNA, BEN, CARL];
  let n = 1;
  let noChinese = false;
  download = (u, opts) => {
    if (u.host === 'v3-cinemeta.strem.io') return json({ meta: { name: 'Some Film', releaseInfo: '1999', country: 'United States' } });
    if (u.pathname.endsWith('/subtitles')) {
      const en = u.searchParams.get('languages') === 'en';
      if (noChinese && !en) return json({ data: [] });
      return json({ data: [{ attributes: { subtitle_id: en ? '1' : '2', language: en ? 'en' : 'zh-cn', download_count: 10, release: 'Some.Film.1999.1080p.BluRay', files: [{ file_id: en ? 11 : 22, file_name: 'f.srt' }] } }] });
    }
    if (u.pathname.endsWith('/download')) return json({ link: `https://dl.example/${JSON.parse(opts.body).file_id}` });
    const english = episode(n);
    if (noChinese && u.pathname !== '/11') return new Response('');
    return new Response(toSrt(u.pathname === '/11' ? english : english.map((c, i) => ({ ...c, text: `${usual}${forms[i % 3]}` }))));
  };
  reply = () => names.map((en, k) => ({ en, zh: [forms[k]] }));
  await run({ imdbId: 'tt2000001', log: () => {} });
  assert.equal(requests.length, 1);
  forms = [ANNA2, BEN2, CARL2];
  n = 2;
  const quiet = await run({ imdbId: 'tt2000001', log: () => {}, translate: false });
  assert.equal(requests.length, 1, 'no request');
  assert.ok(quiet.srt.includes(ANNA2), 'a form never seen is not replaced without asking');
  const res = await run({ imdbId: 'tt2000001', log: () => {}, translate: false, askNames: true });
  assert.equal(requests.length, 2, 'the next episode prepared ahead asks for names, though it never translates');
  assert.ok(res.srt.includes(ANNA) && !res.srt.includes(ANNA2));

  // A machine translation takes the names of the human files.
  noChinese = true;
  n = 3;
  translated = (lines) => lines.map((l) => ({ i: l.i, en_start: l.en.split(' ').slice(0, 3).join(' '), zh: `${usual}${forms[l.i % 3]}` }));
  const machine = await run({ imdbId: 'tt2000001', log: () => {} });
  assert.equal(machine.mode, 'translated');
  assert.ok(machine.srt.includes(ANNA) && !machine.srt.includes(ANNA2));
});

rmSync(DATA, { recursive: true, force: true });
console.log(`characters: ${passed} checks passed`);
