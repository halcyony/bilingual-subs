// Signs that exist in one language only are translated (v0.25-M1): which texts
// are asked for, both directions, the monthly limit, failures that leave the
// subtitle served, and searches that never pay. Claude and OpenSubtitles are a
// stubbed fetch(); nothing touches the network. Run: node test/signs-translate.js
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-signs-tr-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
for (const k of ['SUBDL_API_KEY', 'ASSRT_TOKEN', 'DEEPL_API_KEY', 'WYZIE_API_KEY', 'SUBSOURCE_API_KEY', 'ZHSUB_URL', 'AIOSTREAMS_URL', 'NOTIFY_URL', 'OPENSUBTITLES_USERNAME', 'OPENSUBTITLES_PASSWORD', 'TRANSLATE_SIGNS', 'PREFETCH_NEXT_EPISODE']) process.env[k] = '';
process.env.ANTHROPIC_API_KEY = 'claude-test';
process.env.TRANSLATE_MODEL = 'claude-haiku-5-5';
process.env.OPENSUBTITLES_API_KEY = 'test';
delete process.env.TRANSLATE_MONTHLY_LIMIT_USD;

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });

// ---- Claude ---------------------------------------------------------------

// Every sign request reports 1,000 input and 2,000 output tokens: US$0.0011.
const PER_REQUEST = (1000 * 0.1 + 2000 * 0.5) / 1e6;
const ZH = { 'No entry': '禁止入内', 'Missed call': '未接来电', 'WELCOME TO THE STATION': '欢迎来到车站', 'Platform nine': '九号站台' };
const EN = { 出口: 'Exit', 小心地滑: 'Caution: wet floor', 找John: 'Find John' };
const signRequests = []; // { to, items, body }
const others = []; // every other Claude request
let mode = 'ok'; // 'ok' | 'error' | 'hang' | 'misnumbered'
const claude = (opts) => {
  const body = JSON.parse(opts.body);
  const system = String(body.system);
  const message = (out) => json({
    id: 'msg', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', stop_sequence: null,
    content: [{ type: 'text', text: JSON.stringify(out) }], usage: { input_tokens: 1000, output_tokens: 2000 },
  });
  const content = body.messages[0].content;
  if (!system.startsWith('These are on-screen signs')) {
    others.push(body);
    if (body.output_config.format.schema.properties.glossary) return message({ summary: 'A film.', register: 'Plain.', glossary: [] });
    const items = JSON.parse(content.slice(content.indexOf('Translate:\n') + 'Translate:\n'.length));
    return message({ lines: items.map((it) => ({ i: it.i, en_start: it.en.split(' ').slice(0, 3).join(' '), zh: '你好' })) });
  }
  const items = JSON.parse(content.slice('Translate:\n'.length));
  const to = 'en' in items[0] ? 'zh' : 'en';
  signRequests.push({ to, items, body });
  if (mode === 'error') return json({ type: 'error', error: { type: 'api_error', message: 'broken' } }, 500);
  if (mode === 'hang') return new Promise(() => {});
  const lines = items.map((it) => (to === 'zh'
    ? { i: it.i, en_start: it.en.split(' ').slice(0, 3).join(' '), zh: ZH[it.en] || '招牌' }
    : { i: it.i, zh_start: it.zh.slice(0, 4), en: EN[it.zh] || 'A sign' }));
  return message({ lines: mode === 'misnumbered' ? lines.map((l) => ({ ...l, i: l.i + 7 })) : lines });
};

// ---- OpenSubtitles --------------------------------------------------------

let clock = 20000;
const times = Array.from({ length: 300 }, (_, i) => {
  const start = clock;
  const dur = 1200 + ((i * 7919) % 2500);
  clock += dur + 300 + ((i * 104729) % 4000);
  return { start, end: start + dur };
});
const en = ['Hello, let us go.', 'This place is really quiet.', 'He said he would come back.'];
const zh = ['你好，我们走吧。', '这个地方真的很安静。', '他说他会回来的。'];
const stamp = (ms) => {
  const cs = Math.round(ms / 10);
  const p = (n) => String(n).padStart(2, '0');
  return `${Math.floor(cs / 360000)}:${p(Math.floor(cs / 6000) % 60)}:${p(Math.floor(cs / 100) % 60)}.${p(cs % 100)}`;
};
const line = (start, end, text) => `Dialogue: 0,${stamp(start)},${stamp(end)},Default,,0,0,0,,${text}`;
const assFile = (dialogue, signs) => `[Script Info]
PlayResX: 1280
PlayResY: 720

[V4+ Styles]
Format: Name, Fontname, Fontsize, Alignment, MarginL, MarginR, MarginV
Style: Default,Arial,48,2,20,20,30

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${[...times.map((t, i) => line(t.start, t.end, dialogue[i % 3])), ...signs.map(([start, pos, text]) => line(start, start + 4000, `{\\an5\\pos(${pos})}${text}`))].join('\n')}
`;
const pair = (enSigns, zhSigns) => [assFile(en, enSigns), assFile(zh, zhSigns)];
// Per title: the English file, then the Chinese one.
const titles = {
  1: pair([[2000, '640,360', 'WELCOME TO THE STATION'], [8000, '100,100', 'Platform nine']], [[2000, '640,360', '欢迎来到车站'], [30000, '1100,600', '找John']]),
  2: pair([[2000, '640,360', 'No entry']], [[2000, '640,360', '禁止入内']]),
  3: pair([[2000, '640,360', 'Missed call']], [[30000, '1100,600', '小心地滑']]),
  4: [assFile(en, [[2000, '640,360', 'Ticket office']])],
  // The series: episode 1, and episode 2 with a sign of its own.
  51: pair([], []),
  52: pair([[2000, '640,360', 'No entry']], []),
};

globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(typeof url === 'string' ? url : url.url);
  if (u.host === 'api.anthropic.com') return claude(opts);
  if (u.host === 'v3-cinemeta.strem.io') {
    const videos = u.pathname.includes('/series/') ? [{ season: 1, episode: 1 }, { season: 1, episode: 2 }] : undefined;
    return json({ meta: { name: 'Mock Film', releaseInfo: '1999', country: 'United States', videos } });
  }
  if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/subtitles')) {
    const episode = u.searchParams.get('episode_number');
    const title = episode ? Number(`${u.searchParams.get('parent_imdb_id')}${episode}`) : Number(u.searchParams.get('imdb_id'));
    const isEn = u.searchParams.get('languages') === 'en';
    const ids = (titles[title] || []).map((_, n) => title * 10 + n).filter((id) => (id % 10 === 0) === isEn);
    return json({ data: ids.map((id) => ({ attributes: { subtitle_id: String(id), language: isEn ? 'en' : 'zh-cn', download_count: 100, release: 'Mock.Film.1999', files: [{ file_id: id, file_name: 'x' }] } })) });
  }
  if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/download')) return json({ link: `https://dl.example/${JSON.parse(opts.body).file_id}` });
  if (u.host === 'dl.example') {
    const id = Number(u.pathname.slice(1));
    return new Response(titles[Math.floor(id / 10)][id % 10]);
  }
  throw new Error(`unexpected fetch ${url}`);
};

const { config } = await import('../src/config.js');
const tr = await import('../src/translate.js');
const { addTranslations, textsToTranslate } = await import('../src/signs.js');
const { run } = await import('../src/pipeline.js');
const jobs = await import('../src/jobs.js');

const logs = [];
const log = (l) => logs.push(l);
const spent = async () => (await tr.monthSpend()).usd;
const setSpend = (usd) => {
  mkdirSync(config.logsDir, { recursive: true });
  const d = new Date();
  writeFileSync(path.join(config.logsDir, 'spend.json'), JSON.stringify({ month: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`, usd, translations: 0 }));
};
const words = (signs) => signs.map((s) => s.text);
const search = (n, more = {}) => run({ imdbId: `tt000000${n}`, release: null, log, ...more });
const problems = () => logs.filter((l) => l.includes('signs not translated'));

let passed = 0;
const test = async (name, fn) => {
  mode = 'ok';
  config.translate.anthropicKey = 'claude-test';
  config.translate.signs = true;
  config.translate.monthlyLimitUsd = 2;
  tr.SIGN_TIMEOUT.ms = 20000;
  logs.length = 0;
  signRequests.length = 0;
  others.length = 0;
  setSpend(0);
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};
const sign = (text, start = 0, end = 2000) => ({ start, end, text, an: 8, x: 960, y: 60 });

await test('only a sign that lacks a language is asked for, the longest shown first', () => {
  const nothing = ['招牌\nSignboard', '12:30', '……', '♪ ～ ♪', 'ありがとう', '出口はこちら', '안녕하세요'];
  assert.deepEqual(textsToTranslate(nothing.map((t) => sign(t))), { zh: [], en: [] });
  const signs = [sign('Short', 0, 1000), sign('Long', 0, 20000), sign('Short', 20000, 30000), sign('找John'), sign('小心\n地滑')];
  assert.deepEqual(textsToTranslate(signs), { zh: ['Long', 'Short'], en: ['找John', '小心 地滑'] });
  const got = addTranslations([sign('Long'), sign('找John'), sign('招牌\nSignboard'), sign('12:30')], { zh: new Map([['Long', '长']]), en: new Map([['找John', 'Find John']]) });
  assert.deepEqual(words(got), ['长\nLong', '找John\nFind John', '招牌\nSignboard', '12:30']);
});

await test('both directions: one request each, distinct texts, cost added, the same texts never asked twice', async () => {
  const toZh = await tr.translateSigns(['No entry', 'Missed call', 'No entry'], { to: 'zh', title: 'A Show', log });
  const toEn = await tr.translateSigns(['出口'], { to: 'en', log });
  assert.deepEqual([...toZh].sort(), [['Missed call', '未接来电'], ['No entry', '禁止入内']]);
  assert.deepEqual([...toEn], [['出口', 'Exit']]);
  assert.deepEqual(signRequests.map((r) => [r.to, r.items.length]), [['zh', 2], ['en', 1]]);
  assert.match(signRequests[0].body.system, /"A Show".*phone messages, signboards, captions.*\n.*Simplified Chinese/);
  assert.match(signRequests[1].body.system, /into English/);
  assert.ok(signRequests[0].body.output_config.format.schema.properties.lines);
  assert.ok(Math.abs((await spent()) - 2 * PER_REQUEST) < 1e-9);
  // The same set in another order.
  assert.deepEqual(await tr.translateSigns(['Missed call', 'No entry'], { to: 'zh', log }), toZh);
  assert.equal(signRequests.length, 2);
  assert.ok(Math.abs((await spent()) - 2 * PER_REQUEST) < 1e-9);
});

await test('at most 150 texts and 6,000 characters in a direction, the first ones kept', async () => {
  await tr.translateSigns(Array.from({ length: 200 }, (_, i) => `Door ${i}`), { to: 'zh', log });
  assert.equal(signRequests[0].items.length, 150);
  assert.ok(signRequests[0].items.some((it) => it.en === 'Door 149') && !signRequests[0].items.some((it) => it.en === 'Door 150'));
  const long = Array.from({ length: 10 }, (_, i) => `${i} ${'word '.repeat(200)}`.trim());
  await tr.translateSigns([...long, 'Tiny'], { to: 'zh', log });
  const sent = signRequests[1].items.map((it) => it.en);
  assert.ok(sent.join('').length <= 6000 && sent.includes('Tiny') && sent.length === 6, `${sent.length}`);
});

await test('the monthly limit reached: nothing asked, one log line', async () => {
  setSpend(2);
  assert.equal((await tr.translateSigns(['Limit sign'], { to: 'zh', log })).size, 0);
  assert.equal(signRequests.length, 0);
  assert.equal(problems().length, 1);
  assert.match(problems()[0], /monthly translation limit reached/);
});

await test('a long text reserves for a long answer, a short one still fits', async () => {
  setSpend(2 - 0.001);
  assert.equal((await tr.translateSigns(['信'.repeat(6000)], { to: 'en', log })).size, 0);
  assert.equal(signRequests.length, 0);
  assert.match(problems()[0], /monthly translation limit reached/);
  await tr.translateSigns(['短句'], { to: 'en', log });
  assert.equal(signRequests.length, 1);
});

await test('not set up, switched off or limit 0: nothing asked, one log line', async () => {
  for (const [key, value] of [['anthropicKey', ''], ['signs', false], ['monthlyLimitUsd', 0]]) {
    const before = config.translate[key];
    config.translate[key] = value;
    logs.length = 0;
    assert.equal((await tr.translateSigns(['Off sign'], { to: 'zh', log })).size, 0, key);
    assert.equal(problems().length, 1, key);
    config.translate[key] = before;
  }
  assert.equal(signRequests.length, 0);
});

await test('a misnumbered answer is not used, and not saved', async () => {
  mode = 'misnumbered';
  assert.equal((await tr.translateSigns(['Numbered sign'], { to: 'zh', log })).size, 0);
  assert.match(problems()[0], /out of order/);
  mode = 'ok';
  assert.equal((await tr.translateSigns(['Numbered sign'], { to: 'zh', log })).size, 1);
  assert.equal(signRequests.length, 2);
});

await test('an API error: asked once, the subtitle is served with signs in one language', async () => {
  mode = 'error';
  const result = await search(3);
  assert.match(result.srt, /你好，我们走吧。\nHello, let us go\./);
  assert.deepEqual(words(result.signs), ['Missed call', '小心地滑']);
  assert.equal(result.degraded, false);
  assert.deepEqual(signRequests.map((r) => r.to).sort(), ['en', 'zh'], 'no retry');
  assert.equal(problems().length, 2);
});

await test('a timeout: the subtitle is served with signs in one language', async () => {
  mode = 'hang';
  tr.SIGN_TIMEOUT.ms = 100;
  const result = await search(3);
  assert.deepEqual(words(result.signs), ['Missed call', '小心地滑']);
  assert.equal(result.degraded, false);
  assert.equal(signRequests.length, 2);
  assert.ok(problems().every((l) => /no answer within 0\.1 s/.test(l)) && problems().length === 2, problems().join('\n'));
});

await test('the limit reached in a search: the subtitle is served, nothing asked', async () => {
  setSpend(2);
  const result = await search(3);
  assert.ok(result.srt);
  assert.deepEqual(words(result.signs), ['Missed call', '小心地滑']);
  assert.equal(result.degraded, false);
  assert.equal(signRequests.length, 0);
  assert.match(problems().join('\n'), /monthly translation limit/);
});

await test('a search that never translates asks nothing; a real one pays once, then it is saved', async () => {
  // As a rebuild search.
  const never = () => search(1, { translate: false });
  assert.deepEqual(words((await never()).signs), ['欢迎来到车站\nWELCOME TO THE STATION', 'Platform nine', '找John']);
  assert.equal(signRequests.length, 0);
  const both = ['欢迎来到车站\nWELCOME TO THE STATION', '九号站台\nPlatform nine', '找John\nFind John'];
  const result = await search(1);
  assert.deepEqual(words(result.signs), both);
  assert.equal(result.degraded, false);
  // The sign with both languages is not sent.
  assert.deepEqual(signRequests.map((r) => r.items.map((it) => it.en || it.zh)).sort(), [['Platform nine'], ['找John']]);
  // Built again: from what is saved, also without paying.
  assert.deepEqual(words((await search(1)).signs), both);
  assert.deepEqual(words((await never()).signs), both);
  assert.equal(signRequests.length, 2);
});

await test('nothing is asked when every sign has both languages', async () => {
  const result = await search(2);
  assert.deepEqual(words(result.signs), ['禁止入内\nNo entry']);
  assert.equal(signRequests.length, 0);
  assert.equal(await spent(), 0);
  // The same search with one language missing does ask.
  assert.deepEqual(words((await search(4)).signs), ['招牌\nTicket office']);
  assert.equal(signRequests.length, 1);
});

await test('a machine-translated subtitle gets Chinese on its signs too', async () => {
  titles[6] = [assFile(en.map((l) => `${l} Again.`), [[2000, '640,360', 'Missed call']])];
  const result = await search(6);
  assert.equal(result.mode, 'translated');
  assert.deepEqual(words(result.signs), ['未接来电\nMissed call']);
  assert.equal(signRequests.length, 1);
});

await test('a prefetched next episode has its signs translated, and nothing else', async () => {
  const video = { imdbId: 'tt0000005', season: 1, episode: 1 };
  assert.equal(await jobs.prefetchNext(video, null, log), true, logs.join('\n'));
  const key = jobs.jobKey({ ...video, episode: 2 }, null);
  const saved = JSON.parse(readFileSync(path.join(config.resultsDir, `${key}.signs.json`), 'utf8'));
  assert.deepEqual(words(saved), ['禁止入内\nNo entry']);
  assert.equal(signRequests.length, 1);
  assert.equal(others.length, 0);
});

console.log(`signs-translate: ${passed} tests passed`);
process.exit(0);
