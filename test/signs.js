// On-screen signs (v0.23-M1, src/signs.js): which lines of an ASS track are
// signs, where they are drawn, and that they never mix with the dialogue.
// Made-up lines, a mocked OpenSubtitles, no network. Run: node test/signs.js
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-signs-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
process.env.PREFETCH_NEXT_EPISODE = 'false';
process.env.SUB_WAIT_MS = '20000';
process.env.TRANSLATE_MONTHLY_LIMIT_USD = '';
for (const k of ['SUBDL_API_KEY', 'ASSRT_TOKEN', 'DEEPL_API_KEY', 'ANTHROPIC_API_KEY', 'WYZIE_API_KEY', 'SUBSOURCE_API_KEY', 'ZHSUB_URL', 'AIOSTREAMS_URL', 'NOTIFY_URL', 'OPENSUBTITLES_USERNAME', 'OPENSUBTITLES_PASSWORD']) process.env[k] = '';
process.env.OPENSUBTITLES_API_KEY = 'test';
mkdirSync(process.env.RESULTS_DIR, { recursive: true });

const { parse, toSrt } = await import('../src/subtitle.js');
const { toAss } = await import('../src/ass.js');
const { combineSigns, isSignStyle, retime, signsFileOf, srtWithSigns } = await import('../src/signs.js');
const { readText } = await import('../src/builtin.js');

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};

const stamp = (ms) => {
  const cs = Math.round(ms / 10);
  const p = (n) => String(n).padStart(2, '0');
  return `${Math.floor(cs / 360000)}:${p(Math.floor(cs / 6000) % 60)}:${p(Math.floor(cs / 100) % 60)}.${p(cs % 100)}`;
};
const line = (start, end, text, style = 'Default', effect = '') => `Dialogue: 0,${stamp(start)},${stamp(end)},${style},,0,0,0,${effect},${text}`;
const assFile = (lines, { res = [1280, 720] } = {}) => `[Script Info]
ScriptType: v4.00+
${res ? `PlayResX: ${res[0]}\nPlayResY: ${res[1]}` : ''}

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, Alignment, MarginL, MarginR, MarginV
Style: Default,Arial,48,&H00FFFFFF,2,20,20,30
Style: Signs,Arial,36,&H00FFFFFF,8,20,20,40
Style: Designer,Arial,36,&H00FFFFFF,2,20,20,30

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${lines.join('\n')}
`;
// Plain dialogue, one line every 3 s.
const talk = (n = 30, from = 0) => Array.from({ length: n }, (_, i) => line(from + i * 3000 + 1000, from + i * 3000 + 2500, `Spoken line number ${i}.`));
const words = (signs) => signs.map((s) => s.text);

await test('a style name is a sign or song style only as a whole word', () => {
  for (const name of ['Signs', 'Sign', 'OP', 'ED-romaji', 'Karaoke', 'OP2', 'OPSigns', 'ED_Eng', 'Sign-Top', 'signs', 'Song JP', 'Lyrics']) assert.ok(isSignStyle(name), name);
  for (const name of ['Designer', 'Resigned', 'Lyrica', 'Default', 'Top', 'Edward', 'Opera', 'Italics', 'Song-like'.replace('Song', 'Songbird')]) assert.ok(!isSignStyle(name), name);
});

await test('a position alone does not make a sign; a place away from the dialogue does', () => {
  const cues = parse(assFile([
    ...talk(),
    line(100000, 102000, '{\\pos(640,690)}Placed at the bottom.'),
    line(103000, 105000, '{\\an8\\pos(650,40)}Placed at the top.'),
    line(106000, 108000, '{\\org(1,1)}Only a rotation origin.'),
    line(109000, 111000, '{\\an8}Top without a position.'),
    line(112000, 114000, 'A style called Designer.', 'Designer'),
    line(115000, 117000, '{\\an5\\pos(200,300)}PHONE: 3 missed calls'),
    line(118000, 120000, '{\\an4\\move(100,200,900,200)}SIGNBOARD\\NNo entry'),
    line(121000, 123000, 'Top sign without a position', 'Signs'),
    line(124000, 126000, '{\\pos(640,690)}A sign-styled line at the bottom', 'Signs'),
    line(127000, 129000, '{\\k50}ka{\\k50}ra', 'Default'),
    line(130000, 132000, '{\\p1}m 0 0 l 10 10{\\p0}', 'Signs'),
    line(133000, 135000, 'letter', 'Default', 'fx'),
  ]), 'x.ass');
  assert.deepEqual(cues.slice(30).map((c) => c.text), ['Placed at the bottom.', 'Placed at the top.', 'Only a rotation origin.', 'Top without a position.', 'A style called Designer.']);
  assert.equal(cues.length, 35);
  assert.deepEqual(cues.signs, [
    { start: 115000, end: 117000, text: 'PHONE: 3 missed calls', an: 5, x: 300, y: 450 },
    { start: 118000, end: 120000, text: 'SIGNBOARD\nNo entry', an: 4, x: 150, y: 300 },
    { start: 121000, end: 123000, text: 'Top sign without a position', an: 8, x: 960, y: 60 },
    { start: 124000, end: 126000, text: 'A sign-styled line at the bottom', an: 8, x: 960, y: 1035 },
  ]);
});

await test('positions are scaled from the file\'s picture size, 384x288 when it names none', () => {
  const at = (res, pos) => parse(assFile([...talk(), line(100000, 102000, `{\\an7\\pos(${pos})}Shop`)], { res }), 'x.ass').signs[0];
  assert.deepEqual([at([1920, 1080], '100,200').x, at([1920, 1080], '100,200').y], [100, 200]);
  assert.deepEqual([at([640, 360], '100,200').x, at([640, 360], '100,200').y], [300, 600]);
  assert.deepEqual([at(null, '96,72').x, at(null, '96,72').y], [480, 270]);
});

await test('a track where most lines carry \\pos is a dialogue track', () => {
  const cues = parse(assFile(Array.from({ length: 30 }, (_, i) => line(i * 3000, i * 3000 + 2000, `{\\an1\\pos(100,500)}Line ${i}.`))), 'x.ass');
  assert.equal(cues.length, 30);
  assert.equal(cues.signs, undefined);
});

await test('frame by frame animation becomes one sign; scraps of it are dropped', () => {
  const frames = Array.from({ length: 24 }, (_, i) => line(10000 + i * 40, 10040 + i * 40, `{\\pos(${200 + i * 30},200)}MENU`, 'Signs'));
  const typed = [line(20000, 20040, 'M', 'Signs'), line(20040, 20080, 'ME', 'Signs'), line(20080, 23000, 'MENU', 'Signs')];
  const twice = [line(30000, 32000, '{\\pos(100,100)}EXIT', 'Signs'), line(30000, 32000, '{\\pos(101,101)}EXIT', 'Signs'), line(30000, 32000, '{\\pos(1100,600)}EXIT', 'Signs')];
  const { signs } = parse(assFile([...talk(), ...frames, ...typed, ...twice]), 'x.ass');
  assert.deepEqual(signs.map((s) => [s.text, s.start, s.end]), [['MENU', 10000, 10960], ['MENU', 20080, 23000], ['EXIT', 30000, 32000], ['EXIT', 30000, 32000]]);
  assert.equal(signs[0].x, 300);
});

await test('at most 4 signs at once and 400 per file, the shortest dropped', () => {
  const sign = (start, end, text) => ({ start, end, text, an: 5, x: 100, y: 100 });
  const five = [9000, 8000, 7000, 6000, 5000].map((end) => sign(1000, end, `s${end}`));
  assert.deepEqual(words(combineSigns([], five)).sort(), ['s6000', 's7000', 's8000', 's9000']);
  const many = Array.from({ length: 450 }, (_, i) => sign(i * 10000, i * 10000 + 1000 + (i < 50 ? 0 : 500), `n${i}`));
  const kept = combineSigns([], many);
  assert.equal(kept.length, 400);
  assert.equal(kept[0].text, 'n50');
});

await test('a Chinese sign and the English one of the same time and spot are one sign (owner, 26 Dec 2026)', () => {
  const zh = [{ start: 1000, end: 4000, text: '招牌', an: 5, x: 500, y: 300 }];
  const en = [
    { start: 1200, end: 4000, text: 'Signboard', an: 5, x: 540, y: 320 },
    { start: 1200, end: 4000, text: 'Elsewhere', an: 5, x: 1500, y: 900 },
    { start: 9000, end: 10000, text: 'Later', an: 5, x: 500, y: 300 },
  ];
  assert.deepEqual(words(combineSigns(zh, en)), ['招牌\nSignboard', 'Elsewhere', 'Later']);
  assert.deepEqual(words(zh), ['招牌'], 'the lists given are not changed');
  // A sign with English of its own keeps that.
  assert.deepEqual(words(combineSigns([{ ...zh[0], text: '招牌\nSign' }], [en[0]])), ['招牌\nSign']);
  // One Chinese sign over two English ones that follow each other, and the
  // other way round: each part shows what belongs to it (Codex).
  const at = (start, end, text) => ({ start, end, text, an: 5, x: 500, y: 300 });
  assert.deepEqual(combineSigns([at(1000, 5000, '禁止入内，请走侧门')], [at(1000, 3000, 'No entry'), at(3000, 5000, 'Use side entrance')]), [
    at(1000, 3000, '禁止入内，请走侧门\nNo entry'),
    at(3000, 5000, '禁止入内，请走侧门\nUse side entrance'),
  ]);
  assert.deepEqual(words(combineSigns([at(1000, 3000, '禁止入内'), at(3000, 5000, '请走侧门')], [at(1000, 5000, 'No entry, use side entrance')])), ['禁止入内\nNo entry, use side entrance', '请走侧门\nNo entry, use side entrance']);
  // Placed elsewhere by the other file: still one sign when there is no other.
  const far = { start: 1100, end: 4100, text: 'Signboard', an: 8, x: 1500, y: 900 };
  assert.deepEqual(words(combineSigns(zh, [far])), ['招牌\nSignboard']);
  assert.deepEqual(words(combineSigns(zh, [far, { ...far, y: 100, text: 'Other' }])).sort(), ['Other', 'Signboard', '招牌']);
});

await test('a few words are shown larger than a long sign, both languages on the picture', () => {
  const size = (text) => Number(toAss('', { signs: [{ start: 0, end: 2000, an: 5, x: 960, y: 300, text }] }).match(/Arial\\b0\}\{\\fs(\d+)/)[1]);
  const few = size('未接来电\nMissed call');
  const more = size('今晚七点在车站北口见，别迟到了\nMeet me at the north exit of the station at seven tonight');
  const letter = size('亲爱的由纪，当你读到这封信的时候，我已经离开了这座城市，请不要来找我，也不要告诉任何人\nDear Yuki, by the time you read this letter I will have left this city. Please do not come looking for me, and do not tell anyone about it.');
  assert.ok(few > more && more > letter, `${few} ${more} ${letter}`);
  // The dialogue is laid out as ever: a short line stays one line.
  assert.match(toAss('1\n00:00:00,000 --> 00:00:02,000\n她为什么还没给我回电话？\nWhy?\n'), /她为什么还没给我回电话？\\N\{/);
});

await test('signs get the correction their file\'s lines got', () => {
  const from = Array.from({ length: 20 }, (_, i) => ({ start: 10000 + i * 10000, end: 11000 + i * 10000 }));
  const sign = [{ start: 5000, end: 7000, text: 'a' }, { start: 55000, end: 56000, text: 'b' }, { start: 195000, end: 196000, text: 'c' }];
  const shift = (list, fn) => list.map((c) => ({ start: Math.round(fn(c.start)), end: Math.round(fn(c.end)) }));
  // Another speed and a shift.
  const fast = (t) => t * (25 / 23.976) + 1500;
  retime(sign, from, shift(from, fast)).forEach((s, i) => {
    assert.ok(Math.abs(s.start - fast(sign[i].start)) <= 2, `${s.start}`);
    assert.ok(Math.abs(s.end - fast(sign[i].end)) <= 2, `${s.end}`);
  });
  // A cut in the middle, and lines missing at the start.
  const cut = shift(from, (t) => (t < 100000 ? t + 2000 : t + 9000)).slice(2);
  assert.deepEqual(retime(sign, from, cut).map((s) => s.start), [7000, 57000, 204000]);
  assert.equal(retime(sign, from, from), sign);
});

const SRT = toSrt([
  { start: 1000, end: 3000, text: '<i>一</i>\nOne' },
  { start: 4000, end: 6000, text: 'Two' },
  { start: 10000, end: 12000, text: 'Three' },
]);
const sign = (start, end, text, more = {}) => ({ start, end, text, an: 8, x: 960, y: 60, ...more });

await test('in SRT a sign shows only where no dialogue is, for 700 ms or more', () => {
  const out = srtWithSigns(SRT, [sign(0, 500, 'too short'), sign(2000, 4500, 'between'), sign(3200, 3900, 'also'), sign(4500, 6500, 'covered'), sign(5000, 9000, 'after')]);
  assert.equal(out, toSrt([
    { start: 1000, end: 3000, text: '<i>一</i>\nOne' },
    { start: 3000, end: 4000, text: 'between\nalso' },
    { start: 4000, end: 6000, text: 'Two' },
    { start: 6000, end: 9000, text: 'after' },
    { start: 10000, end: 12000, text: 'Three' },
  ]));
  assert.equal(srtWithSigns(SRT, []), SRT);
  assert.equal(srtWithSigns(SRT, [sign(1500, 2500, 'x')]), SRT);
});

await test('in ASS each sign is drawn at its spot, inside the picture', () => {
  const ass = toAss(SRT, { signs: [sign(1000, 2000, '商店', { an: 5, x: 300, y: 450 }), sign(1000, 2000, 'A rather long sign at the very edge', { an: 5, x: 1920, y: 1080 }), sign(1000, 2000, 'Corner {\\b1}', { an: 7, x: 0, y: 0 })] });
  assert.ok(ass.startsWith(toAss(SRT)), 'the dialogue is as without signs');
  assert.ok(ass.includes('Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\an5\\pos(300,450)}{\\fnMicrosoft YaHei\\b0}{\\fs57}商店\n'));
  assert.ok(ass.includes('{\\an7\\pos(0,0)}{\\fnArial\\b0}{\\fs38}Corner b1\n'));
  const [, x, y] = ass.match(/\\pos\((\d+),(\d+)\)\}[^\n]*edge/);
  assert.ok(+x < 1920 - 300 && +y <= 1080 - 19, `${x},${y}`);
});

// What the code before this change wrote for the same file (run on df8fe65).
await test('a file with no signs gives byte for byte the SRT and ASS of before', () => {
  const ass = String.raw`[Script Info]
PlayResX: 1280
PlayResY: 720

[V4+ Styles]
Format: Name, Fontname, Fontsize, Alignment, MarginL, MarginR, MarginV
Style: Default,Arial,48,2,20,20,30
Style: Italics,Arial,48,2,20,20,30

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,Hello there.
Dialogue: 0,0:00:04.00,0:00:06.00,Default,,0,0,0,,{\pos(640,690)}A line placed at the bottom.
Dialogue: 0,0:00:07.00,0:00:09.00,Default,,0,0,0,,{\an8}A line at the top,\Nin two rows.
Dialogue: 0,0:00:10.00,0:00:12.00,Italics,,0,0,0,,{\i1}Thinking.{\i0}{note}
Dialogue: 0,0:00:13.00,0:00:15.00,Default,,0,0,0,,{\an8\pos(640,40)}Top again.
Dialogue: 1,0:00:13.00,0:00:15.00,Default,,0,0,0,,Top again.
Dialogue: 0,0:00:16.00,0:00:18.00,Default,,0,0,0,,{\p1}m 0 0 l 10 10{\p0}
`;
  const cues = parse(ass, 'x.ass');
  assert.equal(cues.signs, undefined);
  const srt = toSrt(cues);
  assert.equal(srt, '1\n00:00:01,000 --> 00:00:03,000\nHello there.\n\n2\n00:00:04,000 --> 00:00:06,000\nA line placed at the bottom.\n\n3\n00:00:07,000 --> 00:00:09,000\nA line at the top,\nin two rows.\n\n4\n00:00:10,000 --> 00:00:12,000\nThinking.\n\n5\n00:00:13,000 --> 00:00:15,000\nTop again.\n');
  const events = toAss(srt).split('MarginV, Effect, Text\n')[1];
  const en = '{\\fnArial\\b0}{\\fs48}';
  assert.equal(events, [['01', '03', 'Hello there.'], ['04', '06', 'A line placed at the bottom.'], ['07', '09', `A line at the top,\\N${en}in two rows.`], ['10', '12', 'Thinking.'], ['13', '15', 'Top again.']]
    .map(([a, b, t]) => `Dialogue: 0,0:00:${a}.00,0:00:${b}.00,Default,,0,0,0,,${en}${t}\n`).join(''));
});

// ---- the track inside the video -------------------------------------------

// Clusters of one SimpleBlock each, as test/builtin.js writes them.
function videoWith(lines) {
  const num = (v, w) => Buffer.from(Array.from({ length: w }, (_, i) => Math.floor(v / 256 ** (w - 1 - i)) % 256));
  const el = (id, body) => {
    const size = num(body.length, 4);
    size[0] |= 0x10;
    return Buffer.concat([num(id, Math.ceil(id.toString(16).length / 2)), size, body]);
  };
  const parts = [];
  const events = [];
  let at = 0;
  for (const { start, end, style = 'Default', text } of lines) {
    const data = Buffer.from(`0,0,${style},,0,0,0,,${text}`);
    const cluster = el(0x1f43b675, Buffer.concat([el(0xe7, num(start, 4)), el(0xa3, Buffer.concat([Buffer.from([0x83, 0, 0, 0x80]), data]))]));
    events.push({ startMs: start, endMs: end, clusterPos: at, relPos: 9 });
    parts.push(cluster);
    at += cluster.length;
  }
  const file = Buffer.concat(parts);
  const track = { n: 3, codec: 'S_TEXT/ASS', kind: 'text', lang: 'en', name: '', forced: false, sdh: false, zlib: false, strip: null, events };
  return { track, read: async (o, l) => file.subarray(o, o + l) };
}

await test('the video\'s own track: positioned dialogue is read, signs come apart', async () => {
  const lines = [
    ...Array.from({ length: 10 }, (_, i) => ({ start: i * 3000, end: i * 3000 + 2000, text: `Line ${i}.` })),
    { start: 40000, end: 42000, text: '{\\pos(960,1040)}Placed at the bottom.' },
    { start: 43000, end: 45000, text: '{\\an5\\pos(300,300)}PHONE' },
    { start: 46000, end: 48000, style: 'Signs', text: '{\\an8\\pos(960,100)}BOARD' },
    { start: 49000, end: 51000, text: '{\\k50}la' },
  ];
  const { track, read } = videoWith(lines);
  const got = await readText(read, track, { paceMs: 0 });
  assert.equal(got.complete, true);
  assert.equal(got.missing, 0);
  assert.equal(got.raw, undefined);
  assert.equal(got.cues.length, 11);
  assert.equal(got.cues.at(-1).text, 'Placed at the bottom.');
  // The picture size is worked out from the positions (here 1920x1080).
  assert.deepEqual(got.signs, [{ start: 43000, end: 45000, text: 'PHONE', an: 5, x: 300, y: 300 }, { start: 46000, end: 48000, text: 'BOARD', an: 8, x: 960, y: 100 }]);

  // Read in two goes: the same in the end.
  // The file ends early the first time, after the line with PHONE.
  const cut = track.events[12].clusterPos;
  const failing = async (o, l) => (await read(o, l)).subarray(0, Math.max(0, cut - o));
  const first = await readText(failing, track, { paceMs: 0 });
  assert.ok(first.missing > 0 && first.raw.length > 0);
  const second = await readText(read, track, { paceMs: 0, have: first.cues, haveRaw: first.raw });
  assert.deepEqual([second.cues, second.signs], [got.cues, got.signs]);
});

// ---- a whole search, and every entry from the saved copy -------------------

// 300 lines with uneven gaps, so the aligner can tell them apart.
let clock = 20000;
const times = Array.from({ length: 300 }, (_, i) => {
  const start = clock;
  const dur = 1200 + ((i * 7919) % 2500);
  clock += dur + 300 + ((i * 104729) % 4000);
  return { start, end: start + dur };
});
const en = ['Hello, let us go.', 'This place is really quiet.', 'He said he would come back.'];
const zh = ['你好，我们走吧。', '这个地方真的很安静。', '他说他会回来的。'];
const englishAss = assFile([
  ...times.map((t, i) => line(t.start, t.end, en[i % 3])),
  line(2000, 6000, '{\\an5\\pos(640,360)}WELCOME TO THE STATION'),
  line(8000, 12000, '{\\an7\\pos(100,100)}Platform nine'),
  line(times[5].start, times[5].end, '{\\an9\\pos(1200,100)}Departures board'),
]);
// Made for a copy 2 s later than the English one.
const chineseAss = assFile([
  ...times.map((t, i) => line(t.start + 2000, t.end + 2000, zh[i % 3])),
  line(4000, 8000, '{\\an5\\pos(640,360)}欢迎来到车站'),
]);

const json = (o) => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json' } });
const realFetch = globalThis.fetch;
let offline = false;
const secondChinese = toSrt(times.map((t, i) => ({ start: t.start + 2000, end: t.end + 2000, text: `乙${zh[i % 3]}` })));
// 3 has English only: it is translated.
const titles = { 1: [englishAss, chineseAss, secondChinese], 3: [englishAss], 2: [toSrt(times.map((t, i) => ({ ...t, text: en[i % 3] }))), toSrt(times.map((t, i) => ({ ...t, text: zh[i % 3] })))] };
globalThis.fetch = async (url, opts) => {
  const u = new URL(url);
  if (u.hostname === '127.0.0.1') return realFetch(url, opts);
  if (/deepl/.test(u.host)) {
    if (u.pathname.endsWith('/usage')) return json({ character_count: 0, character_limit: 1e9 });
    // Each line comes back in its own tag (src/translate.js).
    return json({ translations: JSON.parse(opts.body).text.map((t) => ({ text: t.replace(/\/>.*$/s, `/>${zh[0]}`) })) });
  }
  assert.ok(!offline, `no new search: ${u.host}`);
  if (u.host === 'v3-cinemeta.strem.io') return json({ meta: { name: 'Mock Film', releaseInfo: '1999', country: 'United States' } });
  if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/subtitles')) {
    const title = Number(u.searchParams.get('imdb_id'));
    const isEn = u.searchParams.get('languages') === 'en';
    const ids = (titles[title] || []).map((_, n) => title * 10 + n).filter((id) => (id % 10 === 0) === isEn);
    return json({ data: ids.map((id) => ({ attributes: { subtitle_id: String(id), language: isEn ? 'en' : 'zh-cn', download_count: 100 - (id % 10), release: 'Mock.Film.1999', files: [{ file_id: id, file_name: 'x' }] } })) });
  }
  if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/download')) return json({ link: `https://dl.example/${JSON.parse(opts.body).file_id}` });
  if (u.host === 'dl.example') {
    const id = Number(u.pathname.slice(1));
    return new Response(titles[Math.floor(id / 10)][id % 10]);
  }
  throw new Error(`unexpected fetch ${url}`);
};

const jobs = await import('../src/jobs.js');
const { app } = await import('../bin/server.js');
const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
const link = async (id, name) => (await realFetch(`http://127.0.0.1:${srv.address().port}/sub/${id}/_/${name}`)).text();
const saved = (id) => path.join(process.env.RESULTS_DIR, `${jobs.jobKey({ imdbId: id, season: null, episode: null }, null)}.srt`);

await test('signs stay out of the dialogue, are saved, and every entry has them from the saved copy', async () => {
  const first = await link('tt0000001', 'Chinese-English.zh.srt');
  const onDisk = readFileSync(saved('tt0000001'), 'utf8');
  assert.equal(parse(onDisk).length, 300);
  assert.ok(!/STATION|Platform|board|车站/.test(onDisk), 'no sign in the saved dialogue');
  assert.match(onDisk, /你好，我们走吧。\nHello, let us go\./);
  const signs = JSON.parse(readFileSync(signsFileOf(saved('tt0000001')), 'utf8'));
  // The Chinese file's sign got its file's correction (2 s earlier), with
  // the English one under it.
  assert.deepEqual(words(signs), ['欢迎来到车站\nWELCOME TO THE STATION', 'Platform nine', 'Departures board']);
  assert.ok(Math.abs(signs[0].start - 2000) <= 150, `${signs[0].start}`);
  assert.equal(signs[1].start, 8000);

  offline = true;
  // SRT: in free time only; the sign during a line of dialogue is left out.
  const cues = parse(first);
  assert.equal(cues.length, 302);
  assert.ok(cues.some((c) => c.text === 'Platform nine') && !first.includes('Departures board'));
  assert.equal(await link('tt0000001', 'Chinese-English.zh.srt'), first);
  for (const name of ['large.zh.ass', 'traditional.zh.ass', 'pinyin.zh.ass', 'jyutping.zh.ass']) {
    const ass = await link('tt0000001', `Chinese-English.${name}`);
    assert.ok(ass.includes('{\\an7\\pos(150,150)}{\\fnArial\\b0}{\\fs38}Platform nine'), name);
    assert.ok(ass.includes('{\\an9\\pos(1800,150)}'), name);
    assert.ok(ass.includes(name === 'traditional.zh.ass' ? '歡迎來到車站' : '欢迎来到车站'), name);
  }
  offline = false;
});

await test('without signs nothing is added: the saved copy is served as it is', async () => {
  const first = await link('tt0000002', 'Chinese-English.zh.srt');
  assert.ok(!existsSync(signsFileOf(saved('tt0000002'))));
  assert.equal(first, readFileSync(saved('tt0000002'), 'utf8'));
  assert.equal(await link('tt0000002', 'Chinese-English.large.zh.ass'), toAss(first));
  // A result saved before this change (no signs file) is served as before.
  writeFileSync(saved('tt0000002'), SRT);
  assert.equal(await link('tt0000002', 'Chinese-English.zh.srt'), SRT);
});

await test('signs move with a result corrected to the video\'s own times', async () => {
  const { run } = await import('../src/pipeline.js');
  const track = { kind: 'text', events: times.map((t) => ({ startMs: t.start + 3000, endMs: t.end + 3000 })) };
  const result = await run({ imdbId: 'tt0000001', release: null, log: () => {}, ruler: { source: 'own', track } });
  assert.ok(Math.abs(parse(result.srt)[0].start - (times[0].start + 3000)) <= 150);
  assert.ok(!/Platform/.test(result.srt));
  const platform = result.signs.find((s) => s.text === 'Platform nine');
  assert.ok(Math.abs(platform.start - 11000) <= 150, `${platform.start}`);
});

await test('the second entries (other timing, "try next") carry their signs too', async () => {
  const main = saved('tt0000001');
  const other = main.replace(/srt$/, 'alt.srt');
  assert.ok(existsSync(other) && existsSync(signsFileOf(other)));
  assert.match(await link('tt0000001', 'Chinese-English.large.alt.zh.ass'), /\\pos\(150,150\)[^\n]*Platform nine/);
  const next = await link('tt0000001', 'Chinese-English.next.zh.srt');
  assert.match(next, /乙你好/);
  assert.ok(next.includes('\nPlatform nine\n'));
  assert.ok(existsSync(signsFileOf(main.replace(/srt$/, 'next.srt'))));
});

await test('a translated result keeps the English signs, untranslated', async () => {
  const { config } = await import('../src/config.js');
  config.translate.deeplKey = 'test:fx';
  const first = await link('tt0000003', 'Chinese-English.zh.srt');
  config.translate.deeplKey = '';
  assert.match(first, /机器翻译/);
  assert.ok(first.includes('\nPlatform nine\n'));
  assert.deepEqual(words(JSON.parse(readFileSync(signsFileOf(saved('tt0000003')), 'utf8'))), ['WELCOME TO THE STATION', 'Platform nine', 'Departures board']);
});

await test('the signs of the video\'s own English track are used when the file has none', async () => {
  const { run } = await import('../src/pipeline.js');
  const track = { kind: 'text', events: times.map((t) => ({ startMs: t.start, endMs: t.end })) };
  const inside = { cues: times.map((t, i) => ({ ...t, text: en[i % 3] })), signs: [sign(9000, 11000, 'ARRIVALS')] };
  const result = await run({ imdbId: 'tt0000002', release: null, log: () => {}, ruler: { source: 'own', track }, builtin: { en: inside } });
  assert.deepEqual(words(result.signs), ['ARRIVALS']);
});

srv.close();
globalThis.fetch = realFetch;
console.log(`signs: ${passed} tests passed`);
process.exit(0);
