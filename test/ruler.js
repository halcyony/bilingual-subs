// Finding the copy being played and reading its times (src/ruler.js), against a
// local server, with a stand-in for readMkv. Run: node test/ruler.js
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-ruler-'));
process.env.LOGS_DIR = path.join(DATA, 'logs');
process.env.AIOSTREAMS_URL = '';

const { config } = await import('../src/config.js');
const { findRuler, readerFor, chooseTrack, ownEntry } = await import('../src/ruler.js');

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};

const SECRET = 'private-user-pass';
const events = (n) => Array.from({ length: n }, (_, i) => ({ startMs: i * 3000, endMs: i % 2 ? i * 3000 + 1500 : null, clusterPos: 1000 + i, relPos: i % 3 ? i : null }));
const track = (o = {}) => ({ n: 3, codec: 'S_TEXT/UTF8', kind: 'text', lang: 'en', name: '', forced: false, sdh: false, zlib: false, strip: null, events: events(200), ...o });
const SIZE = 900_000; // more than the first request
const media = (o = {}) => ({ fps: 23.976, durationMs: 5_400_000, tracks: [track()], ...o });

// A "video file": a JSON header padded to SIZE bytes. The stand-in reads the
// start, then a piece past the first request, as the real reader reads the index.
const fileOf = (info, size = SIZE) => {
  const b = Buffer.alloc(size, 32);
  b.write(`FAKE${JSON.stringify(info)}`);
  return b;
};
const readMkv = async (read, size) => {
  const head = await read(0, 700_000);
  if (head.subarray(0, 4).toString() !== 'FAKE') return null;
  const tail = await read(size - 1000, 5000);
  assert.equal(tail.length, 1000, 'shorter at the end of the file');
  return { ...JSON.parse(head.subarray(4).toString().trim()), bytes: head.length + tail.length };
};

// ---- the server: AIOStreams' list and the files ---------------------------
let streams = [];
let files = {};
let requests = [];
let running = 0;
let most = 0;
const server = createServer(async (req, res) => {
  const id = decodeURIComponent(req.url.split('/').pop());
  if (req.url.startsWith(`/${SECRET}/stream/`)) {
    requests.push('list');
    return res.end(JSON.stringify({ streams }));
  }
  if (req.url.startsWith(`/${SECRET}/play/`)) {
    res.writeHead(302, { location: `/${SECRET}/cdn/${id}` });
    requests.push(`play ${id}`);
    return res.end();
  }
  requests.push(`cdn ${id} ${req.headers.range}`);
  const f = files[id];
  if (!f) { res.statusCode = 404; return res.end(); }
  if (f.status) { res.statusCode = f.status; return res.end('no'); }
  if (f.refuseAfterStart && !req.headers.range.startsWith('bytes=0-')) { res.statusCode = f.refuseAfterStart; return res.end('no'); }
  most = Math.max(most, ++running);
  res.on('close', () => running--);
  if (f.delay) await new Promise((r) => setTimeout(r, f.delay));
  if (f.noRange) return res.end(f.body);
  const [, a, b] = /bytes=(\d+)-(\d+)/.exec(req.headers.range);
  const end = Math.min(Number(b), f.body.length - 1);
  res.writeHead(206, { 'content-range': `bytes ${a}-${end}/${f.body.length}` });
  res.end(f.body.subarray(Number(a), end + 1));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}/${SECRET}`;
config.aiostreamsUrl = `${BASE}/manifest.json`;

const lines = [];
const log = (l) => lines.push(l);
// An entry of the list with its file. `o.file` null = no file behind it.
const add = (id, name, o = {}) => {
  const { info = media(), type = 'debrid', size = SIZE, cached, folderName, ...file } = o;
  files[id] = { body: fileOf(info), ...file };
  streams.push({
    url: `${BASE}/play/${id}`,
    behaviorHints: { filename: name, videoSize: size },
    streamData: { type, filename: name, size, folderName, ...(cached !== undefined && { service: { cached } }) },
  });
};
let title = 0;
const fresh = () => {
  streams = [];
  files = {};
  requests = [];
  return { imdbId: `tt${String(++title).padStart(7, '0')}`, season: null, episode: null };
};
const find = (video, o = {}) => findRuler(video, { videoSize: SIZE, log, readMkv, ...o });
const read = (id) => requests.filter((r) => r.startsWith(`cdn ${id} `)).length;
const NAME = 'Film.1999.1080p.BluRay-GRP.mkv';
const SCRAMBLED = 'GF5SciVAxYMFuCMoVKRsU7UiOPfnWswq.mkv';

await test('not set up, a YouTube id, or nothing to go by: null and no request', async () => {
  const v = fresh();
  config.aiostreamsUrl = '';
  assert.equal(await find(v, { filename: NAME }), null);
  config.aiostreamsUrl = `${BASE}/manifest.json`;
  assert.equal(await find({ imdbId: 'huayu-t1', season: 1, episode: 1 }, { filename: NAME }), null);
  assert.equal(await find(v, { filename: null, videoSize: null }), null);
  assert.equal(requests.length, 0);
});

await test('own copy by name: redirect followed once, two Range requests, address hidden', async () => {
  const v = fresh();
  add('a', 'Other.Film.mkv');
  add('b', NAME);
  const r = await find(v, { filename: NAME });
  assert.equal(r.source, 'own');
  assert.equal(r.file, NAME);
  assert.equal(r.fps, 23.976);
  assert.equal(r.durationMs, 5_400_000);
  assert.equal(r.track, r.tracks[0]);
  assert.deepEqual(r.track.events, events(200));
  assert.deepEqual(requests, ['list', 'play b', 'cdn b bytes=0-716799', `cdn b bytes=${SIZE - 1000}-${SIZE - 1}`]);
  assert.ok(!JSON.stringify(r).includes(SECRET));
  const got = await readerFor(r)(SIZE - 10, 100);
  assert.equal(got.length, 10);
});

await test('remembered: the same result with no request at all', async () => {
  const v = { imdbId: `tt${String(title).padStart(7, '0')}`, season: null, episode: null };
  requests = [];
  const r = await find(v, { filename: NAME });
  assert.deepEqual(r.track.events, events(200));
  assert.equal(r.copy.url, `${BASE}/play/b`);
  assert.equal(requests.length, 0);
});

await test('after a restart the times come from the title file and only the list is asked for the address', async () => {
  const again = await import('../src/ruler.js?restart');
  const v = { imdbId: `tt${String(title).padStart(7, '0')}`, season: null, episode: null };
  requests = [];
  const r = await again.findRuler(v, { filename: NAME, videoSize: SIZE, readMkv });
  assert.deepEqual(r.track.events, events(200));
  assert.deepEqual(requests, ['list']);
  assert.equal((await again.readerFor(r)(0, 4)).toString(), 'FAKE');
});

await test('several with the name: the size decides; different sizes and no match: unknown', async () => {
  let v = fresh();
  add('a', NAME, { size: SIZE + 1 });
  add('b', NAME);
  assert.ok(await find(v, { filename: NAME }));
  assert.equal(read('a'), 0);
  v = fresh();
  add('a', NAME, { size: SIZE + 1 });
  add('b', NAME, { size: SIZE + 2 });
  assert.equal(await find(v, { filename: NAME }), null);
  assert.deepEqual(requests, ['list']);
});

await test('own copy by size when the name is scrambled or missing, only if one entry has it', async () => {
  for (const filename of [SCRAMBLED, null]) {
    const v = fresh();
    add('a', NAME);
    add('b', 'Else.mkv', { size: 5 });
    assert.equal((await find(v, { filename })).file, NAME, String(filename));
  }
  let v = fresh();
  add('a', NAME);
  add('b', 'Else.mkv');
  assert.equal(await find(v, { filename: SCRAMBLED }), null);
  v = fresh();
  add('a', NAME);
  assert.equal(await find(v, { filename: 'Another.Film.2001.1080p.mkv' }), null, 'a real name that is not listed is not matched by size');
});

// The names and sizes seen on the server: the post's size is listed with the
// played name, the file's own size with the name that has ".mkv".
const RENAMED = [
  ['Vampire.Vs.Vampire.1989.1080P.BLURAY.X264-WATCHABLE', 11_657_587_000, 11_085_933_537],
  ['The.Love.Eterne.1963.BDRip.x264-BiPOLAR', 968_297_000, 878_896_576],
  ['Workers.2020.S01E01.1080p.HMAX.WEB-DL.MULTi.DDP5.1.H.264-DUSKLiGHT', 1_843_814_000, 1_611_183_885],
];
const entry = (name, size, type = 'usenet', url = `${name}|${size}`) => ({ url, names: [name], name, size, type, cached: true });

await test('a renamed usenet copy: the three real cases, both ways round', async () => {
  for (const [name, posted, real] of RENAMED) {
    for (const [played, size, listed, listedSize] of [[name, posted, `${name}.mkv`, real], [`${name}.mkv`, real, name, posted]]) {
      const v = { ...fresh(), ...(name.includes('S01E01') && { season: 1, episode: 1 }) };
      add('own', listed, { size: listedSize, type: 'usenet' });
      assert.equal((await find(v, { filename: played, videoSize: size }))?.file, listed, played);
    }
  }
});

await test('a remembered usenet copy that is renamed since still gets its address', async () => {
  const restarted = await import('../src/ruler.js?restarted');
  const v = fresh();
  add('first', 'A.Film.1999-GRP', { type: 'usenet' });
  assert.ok(await find(v, { filename: 'A.Film.1999-GRP' }));
  streams = [];
  add('later', 'A.Film.1999-GRP.mkv', { type: 'usenet', size: Math.round(SIZE * 0.91) });
  // A restart: nothing in memory, the times on disk.
  const r = await restarted.findRuler(v, { filename: 'A.Film.1999-GRP', videoSize: SIZE });
  assert.equal(r?.copy?.url, `${BASE}/play/later`);
});

await test('a renamed copy: a near miss of each rule', async () => {
  const [name, posted, real] = RENAMED[0];
  const own = (e, played = name, size = posted) => ownEntry([e], played, size);
  assert.ok(own(entry(`${name}.mkv`, real)));
  assert.ok(own(entry(`${name.toLowerCase()}.M2TS`, real)), 'case and another video extension');
  assert.ok(own(entry(`${name}.mkv`, real, 'debrid')), 'the played name has no extension');
  assert.ok(own(entry(name, real, 'debrid'), `${name}.mkv`), 'the listed name has no extension');
  assert.ok(own(entry(`${name}.mkv`, real), `${name}.mp4`), 'usenet, both with an extension');
  assert.equal(own(entry(`${name}.mkv`, real, 'debrid'), `${name}.mp4`), null, 'debrid, both with an extension');
  assert.ok(own(entry(`${name}.mkv`, 800), name, 1000), '80%');
  assert.equal(own(entry(`${name}.mkv`, 799), name, 1000), null, 'under 80%');
  assert.equal(own(entry(`${name}.mkv`, 1000), name, 799), null, 'under 80%, the listed one larger');
  assert.equal(own(entry(`${name}.srt`, real)), null, 'not a video extension');
  assert.equal(own(entry(`${name.replace('1080P', '720P')}.mkv`, real)), null, '720p against 1080p');
  assert.equal(own(entry(`${name}.PROPER.mkv`, real)), null);
  assert.equal(own(entry(`${name}.mkv`, null)), null, 'no listed size');
  assert.equal(own(entry(`${name}.mkv`, real), name, null), null, 'no played size');
  assert.equal(own(entry('GF5SciVAxYMFuCMoVKRsU7UiOPfnWswq.mkv', real), 'GF5SciVAxYMFuCMoVKRsU7UiOPfnWswq'), null, 'scrambled');
});

await test('several renamed copies: the nearest size; two equally near: none', () => {
  const at = (size, url) => entry('A.Film-GRP.mkv', size, 'usenet', url);
  const pick = (...list) => ownEntry(list, 'A.Film-GRP', 1000);
  assert.equal(pick(at(900, 'a'), at(950, 'b'), at(1100, 'c')).url, 'b');
  assert.equal(pick(at(950, 'a'), at(1050, 'b')), null);
  assert.equal(pick(at(950, 'a'), at(950, 'b')).url, 'a', 'the same size twice is one answer');
  assert.equal(ownEntry([at(900, 'a'), entry('A.Film-GRP', 1000, 'usenet', 'exact')], 'A.Film-GRP', 1000).url, 'exact');
});

// A very small MP4: 24000/1001 frames a second, the video 5,400,000 ms (to a
// frame), the whole film longer by an audio tail.
const box = (type, ...parts) => {
  const data = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length + 8);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, data]);
};
const u32 = (...n) => Buffer.concat(n.map((v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v); return b; }));
const FRAMES = 129_471; // 5,400,019 ms
const mp4 = ({ frames = FRAMES, movieMs = 5_402_000, moovLast = false } = {}) => {
  const moov = box('moov', box('mvhd', u32(0, 0, 0, 1000, movieMs)), box('trak', box('mdia',
    box('mdhd', u32(0, 0, 0, 24_000, frames * 1001)),
    box('hdlr', u32(0, 0), Buffer.from('vide')),
    box('minf', box('stbl', box('stts', u32(0, 1, frames, 1001)))))));
  const parts = [box('ftyp', Buffer.from('isom')), box('mdat', Buffer.alloc(SIZE)), moov];
  if (!moovLast) parts.splice(1, 2, moov, parts[1]);
  return Buffer.concat(parts);
};

await test('an MP4 own copy: an MKV sibling of its length is used, one 3 s longer is not', async () => {
  for (const moovLast of [false, true]) {
    const v = fresh();
    add('own', 'Film.mp4', { body: mp4({ moovLast }) });
    add('long', 'A.mkv', { size: 1, info: media({ durationMs: 5_403_019 }) });
    add('same', 'B.mkv', { size: 2, info: media({ durationMs: 5_399_100 }) });
    lines.length = 0;
    const r = await find(v, { filename: 'Film.mp4' });
    assert.equal(r?.source, 'sibling', String(moovLast));
    assert.equal(r.file, 'B.mkv');
    assert.equal(r.durationMs, 5_399_100);
    assert.ok(read('long'));
    assert.equal(read('own'), moovLast ? 2 : 1, 'the bytes already read are not asked for again');
    assert.ok(lines.some((l) => l.includes('MP4, no times inside')), lines.join('\n'));
    assert.ok(!lines.join('\n').includes(SECRET) && !/https?:|127\.0\.0\.1/.test(lines.join('\n')));
  }
});

await test('MP4 and AVI copies take none of the three places for siblings', async () => {
  const v = fresh();
  add('own', 'Film.mp4', { body: mp4() });
  ['A.mp4', 'B.avi', 'C.m4v'].forEach((n, i) => add(`no${i}`, n, { size: 10 + i, info: media({ durationMs: 5_399_100 }) }));
  add('same', 'D.mkv', { size: 2, info: media({ durationMs: 5_399_100 }) });
  assert.equal((await find(v, { filename: 'Film.mp4' }))?.file, 'D.mkv');
  assert.ok(!read('no0') && !read('no1') && !read('no2'));
});
await test('an MP4 own copy: the video length counts, not the film\'s; speed must match', async () => {
  const v = fresh();
  add('own', 'Film.mp4', { body: mp4({ movieMs: 5_410_000 }) });
  add('tail', 'A.mkv', { size: 1, info: media({ durationMs: 5_410_000 }) });
  add('film', 'B.mkv', { size: 2, info: media({ fps: 24 }) });
  add('out', 'C.mkv', { size: 3, info: media({ durationMs: 5_401_100 }) });
  assert.equal(await find(v, { filename: 'Film.mp4' }), null);
  assert.ok(read('tail') && read('film') && read('out'));
});

await test('between MKVs the length still has to be within 300 ms', async () => {
  const v = fresh();
  add('own', NAME, { info: media({ tracks: [] }) });
  add('a', 'A.mkv', { size: 1, info: media({ durationMs: 5_400_900 }) });
  assert.equal(await find(v, { filename: NAME }), null);
});

await test('a sibling of the same length and speed; debrid before usenet, same source and group first', async () => {
  const v = fresh();
  add('own', NAME, { info: media({ tracks: [] }) });
  add('usenet', 'Film.1999.1080p.BluRay.x265-GRP.mkv', { type: 'usenet' });
  add('other', 'Film.1999.720p.WEB-DL-ZZZ.mkv', { size: 1 });
  add('alike', 'Film.1999.720p.BluRay-GRP.mkv', { size: 2, info: media({ durationMs: 5_400_250 }) });
  const r = await find(v, { filename: NAME });
  assert.equal(r.source, 'sibling');
  assert.equal(r.file, 'Film.1999.720p.BluRay-GRP.mkv');
  assert.equal(read('usenet') + read('other'), 0);
  assert.equal(r.copy.url, `${BASE}/play/alike`);
});

await test('a sibling is refused by length, by speed, and at most three are tried', async () => {
  const v = fresh();
  add('own', NAME, { info: media({ tracks: [] }) });
  add('long', 'A.mkv', { size: 1, info: media({ durationMs: 5_400_400 }) });
  add('pal', 'B.mkv', { size: 2, info: media({ fps: 25 }) });
  add('bare', 'C.mkv', { size: 3, info: media({ tracks: [] }) });
  add('fourth', 'D.mkv', { size: 4 });
  add('uncached', 'E.mkv', { size: 5, cached: false });
  assert.equal(await find(v, { filename: NAME }), null);
  assert.ok(read('long') && read('pal') && read('bare'));
  assert.equal(read('fourth') + read('uncached'), 0);
});

await test('another episode is not a sibling', async () => {
  const v = { ...fresh(), season: 1, episode: 2 };
  add('own', 'Show.S01E02.1080p-A.mkv', { info: media({ tracks: [] }) });
  add('wrong', 'Show.S01E03.1080p-B.mkv', { size: 1 });
  add('right', 'Show.S01E02.720p-C.mkv', { size: 2 });
  assert.equal((await find(v, { filename: 'Show.S01E02.1080p-A.mkv' })).file, 'Show.S01E02.720p-C.mkv');
  assert.equal(read('wrong'), 0);
});

await test('own length or speed unknown: no sibling; "nothing found" is remembered', async () => {
  for (const info of [media({ tracks: [], durationMs: 0 }), media({ tracks: [], fps: null })]) {
    const v = fresh();
    add('own', NAME, { info });
    add('sib', 'A.mkv', { size: 1 });
    assert.equal(await find(v, { filename: NAME }), null);
    assert.equal(read('sib'), 0);
    requests = [];
    assert.equal(await find(v, { filename: NAME }), null);
    assert.equal(requests.length, 0);
  }
});

await test('"nothing found" is forgotten after a day', async () => {
  const v = fresh();
  add('own', NAME, { body: Buffer.from('mp4 data') });
  assert.equal(await find(v, { filename: NAME }), null);
  requests = [];
  const real = Date.now;
  Date.now = () => real() + 25 * 60 * 60 * 1000;
  try {
    await find(v, { filename: NAME });
  } finally {
    Date.now = real;
  }
  assert.equal(requests[0], 'list');
});

await test('no Range support: null, one request', async () => {
  const v = fresh();
  add('own', NAME, { noRange: true });
  assert.equal(await find(v, { filename: NAME }), null);
  assert.equal(requests.filter((r) => r.startsWith('cdn')).length, 1);
});

await test('a 429 stops everything and is not remembered', async () => {
  const v = fresh();
  add('own', NAME, { info: media({ tracks: [] }) });
  add('a', 'A.mkv', { size: 1, status: 429 });
  add('b', 'B.mkv', { size: 2 });
  assert.equal(await find(v, { filename: NAME }), null);
  assert.equal(read('b'), 0);
  requests = [];
  await find(v, { filename: NAME });
  assert.equal(requests[0], 'list', 'asked again');
});

await test('a 429 on a later read, passed on by the reader, stops the search too', async () => {
  const v = fresh();
  add('own', NAME, { info: media({ tracks: [] }) });
  add('a', 'A.mkv', { size: 1, refuseAfterStart: 429 });
  add('b', 'B.mkv', { size: 2 });
  assert.equal(await find(v, { filename: NAME }), null);
  assert.equal(read('a'), 2);
  assert.equal(read('b'), 0);
});

await test('readerFor: two at a time, over for good after a 429 or three failures', async () => {
  fresh();
  files.f = { body: fileOf(media()), delay: 30 };
  most = 0;
  const gentle = readerFor({ url: `${BASE}/play/f`, size: SIZE });
  await Promise.all([0, 1, 2, 3, 4, 5].map((i) => gentle(i, 10)));
  assert.equal(most, 2);
  for (const [status, expected] of [[429, 1], [503, 3]]) {
    files.f = { status };
    requests = [];
    const r = readerFor({ url: `${BASE}/cdn/f`, size: SIZE });
    for (let i = 0; i < 5; i++) await assert.rejects(r(i, 10), (e) => e.status === status && !e.message.includes(SECRET));
    assert.equal(requests.length, expected);
  }
});

await test('a slow server: null within the budget, not remembered', async () => {
  const v = fresh();
  add('own', NAME, { delay: 2000 });
  const started = Date.now();
  assert.equal(await find(v, { filename: NAME, budgetMs: 300 }), null);
  assert.ok(Date.now() - started < 800);
  files.own.delay = 0;
  assert.ok(await find(v, { filename: NAME }), 'found on the next try');
});

await test('nothing throws: a reader that does, a list that is nonsense', async () => {
  let v = fresh();
  add('own', NAME);
  assert.equal(await find(v, { filename: NAME, readMkv: () => { throw new Error(`boom ${BASE}`); } }), null);
  v = fresh();
  streams = [null, {}, { url: 5 }, { url: 'magnet:x', behaviorHints: { filename: NAME } }];
  assert.equal(await find(v, { filename: NAME }), null);
});

await test('which track: not forced, English text, English picture, Chinese text, Chinese picture, then any full one', () => {
  const film = { imdbId: 'tt1', season: null, episode: null };
  const all = [
    track({ forced: true }), track({ name: 'Commentary' }), track({ events: events(99) }),
    track({ lang: 'fr' }), track({ lang: 'zh', kind: 'picture' }), track({ lang: 'zh' }), track({ kind: 'picture' }), track(),
  ];
  for (const want of [7, 6, 5, 4, 3]) {
    assert.equal(chooseTrack(all, film, 5_400_000), all[want]);
    all[want] = track({ events: [] });
  }
  assert.equal(chooseTrack(all, film, 5_400_000), null);
  const short = [track({ events: events(60) })];
  assert.ok(chooseTrack(short, { ...film, season: 1, episode: 1 }, 1_400_000));
  assert.equal(chooseTrack(short, film, 1_400_000), null);
});

const RULERS = path.join(process.env.LOGS_DIR, 'rulers');
const fileOfTitle = (v, filename = NAME) => path.join(RULERS, `${createHash('sha256').update(`${v.imdbId}|${filename}|${SIZE}`).digest('hex').slice(0, 32)}.json`);

await test('a track of animated signs is no ruler: the dialogue in another language is, also for a title remembered before', async () => {
  const film = { imdbId: 'tt1', season: null, episode: null };
  const signs = track({ events: events(27268) });
  const zh = track({ lang: 'zh', events: events(345) });
  assert.ok(chooseTrack([signs, zh], film, 1_440_000) === zh, 'the Chinese dialogue');
  assert.ok(chooseTrack([signs], film, 1_440_000) === null);
  assert.equal(chooseTrack([track({ events: events(2643) })], film, 7_560_000)?.events.length, 2643, 'pictures of a film: shows and clears');
  const v = fresh();
  add('own', NAME);
  assert.ok(await find(v, { filename: NAME }));
  const f = fileOfTitle(v);
  const saved = JSON.parse(readFileSync(f, 'utf8'));
  const one = saved.tracks[saved.chosen];
  saved.tracks = [{ ...one, events: Array.from({ length: 27268 }, (_, n) => [n * 40, n * 40 + 40, 1, 1]) }, { ...one, lang: 'zh', events: Array.from({ length: 345 }, (_, n) => [n * 4000, n * 4000 + 2000, 1, 1]) }];
  saved.chosen = 0;
  writeFileSync(f, JSON.stringify(saved));
  assert.equal((await find(v, { filename: NAME })).track.events.length, 345);
});
const ours = () => readdirSync(RULERS).filter((f) => /^[0-9a-f]{32}\.json$/.test(f));

await test('a remembered title: its own file with the key, numbers only, no address; other languages keep no events', async () => {
  const v = fresh();
  add('own', NAME, { info: media({ tracks: [track(), track({ lang: 'fr' })] }) });
  const r = await find(v, { filename: NAME });
  assert.equal(r.tracks.length, 2);
  assert.equal(r.tracks[1].events.length, 0);
  const text = readFileSync(fileOfTitle(v), 'utf8');
  assert.equal(JSON.parse(text).key, `${v.imdbId}|${NAME}|${SIZE}`);
  assert.ok(!text.includes(SECRET) && !/https?:|127\.0\.0\.1/.test(text));
});

await test('a save touches only its own title\'s file', async () => {
  const before = new Map(ours().map((f) => [f, [statSync(path.join(RULERS, f)).mtimeMs, readFileSync(path.join(RULERS, f), 'utf8')]]));
  const v = fresh();
  add('own', NAME);
  await find(v, { filename: NAME });
  assert.deepEqual(ours().filter((f) => !before.has(f)), [path.basename(fileOfTitle(v))]);
  for (const [f, was] of before) assert.deepEqual([statSync(path.join(RULERS, f)).mtimeMs, readFileSync(path.join(RULERS, f), 'utf8')], was);
  assert.deepEqual(readdirSync(RULERS).filter((f) => f.endsWith('.tmp')), []);
});

await test('a damaged file, or one for another key, is read again from the copy', async () => {
  const v = fresh();
  add('own', NAME);
  await find(v, { filename: NAME });
  const file = fileOfTitle(v);
  const good = JSON.parse(readFileSync(file, 'utf8'));
  for (const bad of ['{"key":', 'null', JSON.stringify({ ...good, tracks: 5 }), JSON.stringify({ ...good, chosen: 9 }), JSON.stringify({ ...good, key: 'other' })]) {
    writeFileSync(file, bad);
    requests = [];
    const r = await find(v, { filename: NAME });
    assert.deepEqual(r?.track.events, events(200), bad.slice(0, 40));
    assert.ok(read('own') > 0, bad.slice(0, 40));
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).key, good.key);
  }
});

await test('at most 200 files, the oldest by time out; other files in the folder are left alone', async () => {
  const foreign = ['notes.txt', 'settings.json', `${'a'.repeat(32)}.json.bak`, `${'A'.repeat(32)}.json`];
  for (const f of foreign) {
    writeFileSync(path.join(RULERS, f), 'mine');
    utimesSync(path.join(RULERS, f), 1, 1);
  }
  const first = fresh();
  add('own', NAME, { body: Buffer.from('mp4') });
  await find(first, { filename: NAME });
  utimesSync(fileOfTitle(first), 1000, 1000);
  for (let i = 0; i < 205; i++) {
    const v = fresh();
    add('own', NAME, { body: Buffer.from('mp4') });
    await find(v, { filename: NAME });
  }
  assert.equal(ours().length, 200);
  assert.ok(!ours().includes(path.basename(fileOfTitle(first))), 'oldest out');
  for (const f of foreign) assert.equal(readFileSync(path.join(RULERS, f), 'utf8'), 'mine', f);
});

await test('nothing private is logged', () => {
  assert.ok(lines.length > 10);
  assert.ok(!lines.join('\n').includes(SECRET) && !/https?:|127\.0\.0\.1/.test(lines.join('\n')));
});

server.closeAllConnections();
server.close();
console.log(`${passed} passed`);
