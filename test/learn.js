// Checks for the extra entries: Traditional, pinyin, Jyutping and idiom notes
// (src/learn.js). Saved results are put in a temp folder by hand, so nothing
// touches the network. The Chinese here is test input; readings and meanings
// come from the packages. Run: node test/learn.js
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-learn-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
process.env.PREFETCH_NEXT_EPISODE = 'false';
process.env.LARGE_CHINESE = 'false';
process.env.NEXT_ENTRY = 'false';
for (const k of ['ENTRY_TRADITIONAL', 'ENTRY_PINYIN', 'ENTRY_JYUTPING', 'IDIOM_NOTES', 'ADDON_TOKEN', 'PUBLIC_URL', 'SUBTITLE_LANG', 'SUBTITLE_LABEL', 'ZHSUB_URL', 'OPENSUBTITLES_API_KEY', 'SUBDL_API_KEY', 'ASSRT_TOKEN', 'DEEPL_API_KEY', 'ANTHROPIC_API_KEY', 'WYZIE_API_KEY', 'SUBSOURCE_API_KEY']) process.env[k] = '';
mkdirSync(process.env.RESULTS_DIR, { recursive: true });

const { config } = await import('../src/config.js');
const { buildAddon, requestContext } = await import('../src/addon.js');
const { jobKey } = await import('../src/jobs.js');
const { parseVideoId, videoKey } = await import('../src/episode.js');
const { app } = await import('../bin/server.js');

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};

const save = (id, cues) => {
  const key = jobKey(parseVideoId(id), null);
  const t = (s) => `00:00:${String(s).padStart(2, '0')},000`;
  writeFileSync(path.join(process.env.RESULTS_DIR, `${key}.srt`), cues.map((c, i) => `${i + 1}\n${t(i * 2 + 1)} --> ${t(i * 2 + 2)}\n${c}\n`).join('\n'));
  writeFileSync(path.join(process.env.RESULTS_DIR, `${key}.meta.json`), JSON.stringify({ at: Date.now(), degraded: false, video: videoKey(parseVideoId(id)) }));
};

const addon = buildAddon(() => {});
const ask = async (id) => (await requestContext.run({ baseUrl: 'https://subs.example.test' }, () => addon.get('subtitles', 'movie', id, {}))).subtitles;

const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
const get = async (p) => {
  const res = await fetch(`http://127.0.0.1:${srv.address().port}/sub/${p}`);
  return { type: res.headers.get('content-type'), cache: res.headers.get('cache-control'), body: await res.text() };
};
// Each event's on-screen lines, without the style commands.
const events = (ass) => ass.split('\n').filter((l) => l.startsWith('Dialogue:'))
  .map((l) => l.split(',,0,0,0,,')[1].split('\\N').map((s) => s.replace(/\{[^}]*\}/g, '')));
const file = async (kind, id = 'tt0000010') => get(`${id}/_/Chinese-English.${kind}.zh.ass`);

save('tt0000010', [
  '银行行长重新开始。\nThe bank manager starts again.',
  '他一无所有，\n头发长大了！\nHe has nothing,\nhis hair grew!',
  'OK, "3000"?\nEnglish only',
  '一只狗在里面\nA dog is inside',
]);

await test('all off by default: the list is as before', async () => {
  for (const k of ['entryTraditional', 'entryPinyin', 'entryJyutping', 'idiomNotes']) assert.equal(config[k], false, k);
  assert.deepEqual((await ask('tt0000010')).map((s) => s.id), ['bilingual-tt0000010']);
});

await test('each switch adds its entry, read when the list is asked for', async () => {
  config.entryTraditional = config.entryPinyin = config.entryJyutping = true;
  const subs = await ask('tt0000010');
  assert.deepEqual(subs.slice(1).map((s) => [s.url.split('/').at(-1), s.label]), [
    ['Chinese-English.traditional.zh.ass', 'Chinese-English (Traditional, timing not checked)'],
    ['Chinese-English.pinyin.zh.ass', 'Chinese-English (pinyin, timing not checked)'],
    ['Chinese-English.jyutping.zh.ass', 'Chinese-English (Jyutping, timing not checked)'],
  ]);
  assert.equal(new Set(subs.map((s) => s.id)).size, 4);
  for (const [v, want] of [['true', true], ['1', true], ['false', false], ['', false]]) {
    process.env.ENTRY_PINYIN = v;
    const { config: c } = await import(`../src/config.js?${Math.random()}`);
    assert.equal(c.entryPinyin, want, `ENTRY_PINYIN=${v}`);
  }
  process.env.ENTRY_PINYIN = '';
});

await test('Traditional: the same lines, converted', async () => {
  const r = await file('traditional');
  assert.match(r.type, /^text\/x-ssa/);
  assert.equal(r.cache, 'max-age=3600');
  assert.deepEqual(events(r.body).slice(0, 2), [
    ['銀行行長重新開始。', 'The bank manager starts again.'],
    ['他一無所有，', '頭髮長大了！', 'He has nothing,', 'his hair grew!'],
  ]);
});

await test('pinyin: read by word, one line each of pinyin, Chinese and English', async () => {
  const e = events((await file('pinyin')).body);
  assert.deepEqual(e[0], ['yín háng háng zhǎng chóng xīn kāi shǐ.', '银行行长重新开始。', 'The bank manager starts again.']);
  assert.deepEqual(e[1], ['tā yì wú suǒ yǒu, tóu fa zhǎng dà le!', '他一无所有， 头发长大了！', 'He has nothing, his hair grew!']);
  assert.deepEqual(e[2], ['OK, "3000"? English only'], 'no Chinese: no pinyin line');
});

await test('pinyin: a Traditional file is read the same way and shown as it is', async () => {
  save('tt0000011', ['銀行行長重新開始。\nAgain.']);
  assert.deepEqual(events((await file('pinyin', 'tt0000011')).body)[0], ['yín háng háng zhǎng chóng xīn kāi shǐ.', '銀行行長重新開始。', 'Again.']);
});

await test('Jyutping: Simplified text gets the readings of its Traditional words', async () => {
  const e = events((await file('jyutping')).body);
  assert.deepEqual(e[3], ['jat1 zek3 gau2 zoi6 leoi5 min6', '一只狗在里面', 'A dog is inside']);
});

await test('idiom notes: only when on, one a cue, short, only in pinyin and Jyutping', async () => {
  assert.doesNotMatch((await file('pinyin')).body, /CC-CEDICT/);
  config.idiomNotes = true;
  for (const kind of ['pinyin', 'jyutping']) {
    const { body } = await file(kind);
    assert.match(body, /^\[Script Info\]\n; Idiom meanings: CC-CEDICT.*CC BY-SA 4\.0/);
    const e = events(body);
    assert.equal(e[1].length, 4);
    assert.match(e[1][3], /^一无所有: [a-z]/);
    assert.ok([...e[1][3]].length <= 60, e[1][3]);
    assert.doesNotMatch(e[1][3], /idiom|\(/);
    assert.equal(e[0].length, 3, 'no idiom, no note');
  }
  assert.doesNotMatch((await file('traditional')).body, /CC-CEDICT|一無所有:/);
  save('tt0000012', ['他一無所有，一炮而紅\nBoth.']);
  const [cue] = events((await file('pinyin', 'tt0000012')).body);
  assert.equal(cue.length, 4, 'two idioms, one note');
  assert.match(cue[3], /^一無所有: /, 'found in Traditional text too');
  config.idiomNotes = false;
});

await test('long lines are made smaller, not wrapped', async () => {
  save('tt0000013', [`${'好'.repeat(40)}\n${'word '.repeat(30).trim()}`]);
  const { body } = await file('pinyin', 'tt0000013');
  const sizes = [...body.split('\n').find((l) => l.startsWith('Dialogue:')).matchAll(/\\fs(\d+)/g)].map((m) => +m[1]);
  assert.equal(events(body)[0].length, 3);
  assert.ok(sizes[0] * 40 * 4 * 0.5 <= 1800 && sizes[1] * 40 <= 1800 && sizes[2] < 48, String(sizes));
});

await test('placeholders and temporary subtitles get the same treatment', async () => {
  // A search that never ends until let go.
  const realFetch = globalThis.fetch;
  const held = [];
  let letGo = false;
  globalThis.fetch = (url, opts) => {
    if (new URL(url).hostname === '127.0.0.1') return realFetch(url, opts);
    return letGo ? Promise.reject(new Error('no network in tests')) : new Promise((_, reject) => held.push(reject));
  };
  config.opensubtitles.apiKey = 'test';
  config.subWaitMs = 100;
  try {
    const py = await file('pinyin', 'tt0000014');
    assert.equal(py.cache, 'no-store');
    const [cue] = events(py.body);
    assert.equal(cue.length, 3);
    assert.equal(cue[1], '中英字幕准备中…请稍后重新选择');
    assert.match(events((await file('traditional', 'tt0000014')).body)[0][0], /^中英字幕準備中/);
    // A result saved for another copy of the title is shown meanwhile.
    save('tt0000015', ['一只狗\nA dog']);
    const other = await get(`tt0000015/${Buffer.from('Other.Copy.1080p.mkv').toString('base64url')}/Chinese-English.jyutping.zh.ass`);
    assert.equal(other.cache, 'no-store');
    assert.ok(events(other.body).some((l) => l[0] === 'jat1 zek3 gau2'), other.body);
  } finally {
    letGo = true;
    held.splice(0).forEach((reject) => reject(new Error('no network in tests')));
    config.opensubtitles.apiKey = '';
    await new Promise((r) => setTimeout(r, 500));
    globalThis.fetch = realFetch;
  }
});

await test('the usual links are unchanged', async () => {
  const srt = await get('tt0000010/_/Chinese-English.zh.srt');
  assert.match(srt.body, /^1\n00:00:01,000/);
  const large = await file('large');
  assert.equal(events(large.body)[0].length, 2);
  assert.doesNotMatch(large.body, /yín/);
});

config.entryTraditional = config.entryPinyin = config.entryJyutping = false;
srv.close();
console.log(`learn: ${passed} passed`);
