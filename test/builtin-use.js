// Using the text built into the video (v0.21-M2): when it is read, which side
// of it is used, and what is kept. Made-up lines in a made-up MKV, the real
// src/mkv.js and src/builtin.js, mock sites, no network.
// Run: node test/builtin-use.js
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-builtin-use-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = '';
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
process.env.PREFETCH_NEXT_EPISODE = 'false';
process.env.TRANSLATE_MONTHLY_LIMIT_USD = '';
for (const k of ['SUBDL_API_KEY', 'ASSRT_TOKEN', 'DEEPL_API_KEY', 'ANTHROPIC_API_KEY', 'WYZIE_API_KEY', 'SUBSOURCE_API_KEY', 'ZHSUB_URL', 'OPENSUBTITLES_USERNAME', 'OPENSUBTITLES_PASSWORD', 'AIOSTREAMS_URL', 'NOTIFY_URL']) process.env[k] = '';
process.env.OPENSUBTITLES_API_KEY = 'test';

const { config } = await import('../src/config.js');
const { toSrt, parse } = await import('../src/subtitle.js');
const { readMkv } = await import('../src/mkv.js');
const { makeMkv, read: readFrom } = await import('./make-mkv.js');
const jobs = await import('../src/jobs.js');
const { videoKey } = await import('../src/episode.js');

const zh = ['你好，我们走吧。', '这个地方真的很安静。', '他说他会回来的。', '希望是一件好事。'];
const en = ['Hello, let us go.', 'This place is really quiet.', 'He said he would come back.', 'Hope is a good thing.'];


// The video's own lines, in whole milliseconds.
const video = (n = 400, from = 5000, a = 7919, b = 104729) => {
  let t = from;
  return Array.from({ length: n }, (_, i) => {
    const start = t;
    const dur = 1200 + ((i * a) % 2500);
    t += dur + 300 + ((i * b) % 4000);
    return { start, end: start + dur };
  });
};
const VIDEO = video();
// Lines of some other title.
const OTHER = video(380, 12000, 3571, 7477);
const srt = (times, text) => toSrt(times.map((c, i) => ({ start: Math.round(c.start), end: Math.round(c.end), text: text(i) })));
const at = (times, speed = 1, shift = 0) => times.map((c) => ({ start: c.start * speed + shift, end: c.end * speed + shift }));
// Lines from..to (shares of the file) later by `ms`.
const jump = (times, from, to, ms) => times.map((c, i) => (i >= from * times.length && i < to * times.length ? { start: c.start + ms, end: c.end + ms } : c));
const english = (times, tag = '') => srt(times, (i) => `${en[i % 4]}${tag}`);
const chinese = (times, mark = '甲') => srt(times, (i) => `${mark}${zh[i % 4]}`);
const bilingual = (times, mark = '甲') => srt(times, (i) => `${mark}${zh[i % 4]}\n${en[i % 4]}`);

const RELEASE = 'Mock.Film.1999.1080p.BluRay.x264-GRP';
const PLAIN = 'Mock.Film.1999';
// imdb number -> [{ lang: 'en' | 'zh-cn', body, release, hold }]
const titles = new Map();
const calls = { downloads: 0, translator: 0 };
const json = (o) => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  if (u.host === 'v3-cinemeta.strem.io') {
    const series = u.pathname.includes('/series/');
    return json({ meta: { name: 'Mock Film', releaseInfo: '1999', country: 'United States', ...(series ? { videos: [1, 2, 3].map((episode) => ({ season: 1, episode })) } : {}) } });
  }
  if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/subtitles')) {
    const title = Number(u.searchParams.get('imdb_id') ?? u.searchParams.get('parent_imdb_id'));
    const isEn = u.searchParams.get('languages') === 'en';
    const data = (titles.get(title) || []).map((f, n) => ({ f, n })).filter(({ f }) => (f.lang === 'en') === isEn)
      .map(({ f, n }) => ({ attributes: { subtitle_id: `${title}-${n}`, language: f.lang, download_count: 100 - n, release: f.release || PLAIN, files: [{ file_id: title * 100 + n, file_name: `${n}.srt` }] } }));
    return json({ data });
  }
  if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/download')) return json({ link: `https://dl.mock/${JSON.parse(opts.body).file_id}` });
  if (u.host === 'dl.mock') {
    const id = Number(u.pathname.slice(1));
    const f = titles.get(Math.floor(id / 100))[id % 100];
    calls.downloads++;
    await f.hold;
    return new Response(f.body);
  }
  if (/deepl/.test(u.host)) {
    if (u.pathname.endsWith('/usage')) return json({ character_count: 0, character_limit: 1e9 });
    const body = JSON.parse(opts.body);
    calls.translator++;
    // Each line comes back in its own tag (src/translate.js).
    return json({ translations: body.text.map((t) => ({ text: t.replace(/\/>.*$/s, `/>${zh[0]}`) })) });
  }
  throw new Error(`unexpected fetch ${url}`);
};


const within = (p, ms = 20000) => {
  let timer;
  return Promise.race([p, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`still waiting after ${ms} ms`)), ms); })]).finally(() => clearTimeout(timer));
};
let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};

// The words inside the video are marked, to be told from the sites'.
const insideZh = (i) => `内${zh[i % 4]}`;
const insideEn = (i) => `${en[i % 4]} Inside.`;

// A made-up MKV with subtitle tracks, and its ruler as src/ruler.js returns it.
async function copy({ zhLines = null, enLines = null, source = 'own', relative = true } = {}) {
  const tracks = [];
  const events = [];
  const add = (n, language, times, text) => {
    tracks.push({ n, language, codec: 'S_TEXT/UTF8' });
    times.forEach((c, i) => events.push({ track: n, startMs: c.start, endMs: c.end, data: text(i) }));
  };
  if (enLines) add(2, 'eng', enLines, insideEn);
  if (zhLines) add(3, 'chi', zhLines, insideZh);
  const { buffer } = makeMkv({ durationMs: VIDEO.at(-1).end + 5000, tracks, events, relative });
  const info = await readMkv(readFrom(buffer), buffer.length);
  // The times of the video: a track of pictures when it has no text track.
  const track = info.tracks.find((t) => t.kind === 'text')
    || { n: 9, lang: 'en', kind: 'picture', events: VIDEO.map((c) => ({ startMs: c.start, endMs: c.end })) };
  const ruler = { track, tracks: info.tracks.filter((t) => t.kind === 'text').concat(track.n === 9 ? [track] : []), source, fps: 24, durationMs: info.durationMs, file: 'Mock.mkv' };
  return { ruler, buffer };
}

// Stand-ins for the search and for the reader of the copy.
const reader = { made: 0, requests: 0 };
const play = ({ ruler, buffer }, { make, sleep } = {}) => {
  jobs.useRuler(async () => ruler);
  Object.assign(reader, { made: 0, requests: 0 });
  jobs.useReader(() => {
    const n = ++reader.made;
    const plain = readFrom(buffer);
    const read = make ? make(n, plain) : plain;
    return async (o, l) => {
      reader.requests++;
      return read(o, l);
    };
  }, { nextPlay: 0, paceMs: 0, sleep: sleep || (async () => {}) });
};

const id = (n) => ({ imdbId: `tt${String(n).padStart(7, '0')}`, season: null, episode: null });
const file = (n, ext = 'srt') => path.join(process.env.RESULTS_DIR, `${jobs.jobKey(id(n), RELEASE)}.${ext}`);
const saved = (n) => readFileSync(file(n), 'utf8');
const meta = (n) => JSON.parse(readFileSync(file(n, 'meta.json'), 'utf8'));
const textDir = path.join(process.env.LOGS_DIR, 'builtin');
const kept = () => (existsSync(textDir) ? readdirSync(textDir) : []);
const state = (n, lang, size = null) => {
  const key = createHash('sha256').update(`${videoKey(id(n))}|${RELEASE}|${size || ''}`).digest('hex').slice(0, 32);
  const f = path.join(textDir, `${key}.${lang}.json`);
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
};

const quiet = () => {};
let logged = [];
const log = (l) => logged.push(l);
// A play: the subtitle, then whatever follows it.
const ensure = async (n, extra = {}) => {
  logged = [];
  const r = await jobs.ensure(id(n), RELEASE, log, extra.file || {}, extra.opts);
  await within(jobs.textSettled());
  await within(jobs.nothingRuns());
  return { ...r, log: logged.join('\n') };
};
const count = (text, what) => text.split(what).length - 1;

const siteFiles = (zhTimes = VIDEO) => [
  { lang: 'en', body: english(VIDEO), release: RELEASE },
  { lang: 'zh-cn', body: chinese(zhTimes), release: RELEASE },
];

await test('both languages inside: merged, saved after the first subtitle, and never logged', async () => {
  titles.set(1, siteFiles());
  play(await copy({ zhLines: VIDEO, enLines: VIDEO }));
  const r = await ensure(1, { file: { videoSize: 4242 } });
  assert.equal(r.ok, true);
  const srt = saved(1);
  assert.ok(count(srt, '内') > 390 && count(srt, 'Inside.') > 390);
  assert.equal(count(srt, '甲'), 0);
  assert.deepEqual([meta(1).mode, meta(1).zh, meta(1).text, meta(1).videoSize, meta(1).timing.ok], ['merged', 'builtin:zh', 'en+zh', 4242, true]);
  assert.match(r.log, /built-in text: zh track 3 \(S_TEXT\/UTF8\), 400 of 400 lines, \d+ s, \d+ requests/);
  assert.match(r.log, /built-in text: en track 2 /);
  assert.ok(r.log.indexOf('zh track') < r.log.indexOf('en track'), 'Chinese first');
  assert.match(r.log, /Inside the video: Chinese and English used/);
  assert.match(r.log, /saved subtitle rebuilt/);
  assert.doesNotMatch(r.log, /内|Inside\.|你好/);
  assert.equal(kept().length, 2);
  assert.equal(state(1, 'zh', 4242).cues.length, 400);
  // The next play, without the size (the subtitle link has none): nothing is read or built again.
  const before = reader.requests;
  const again = await ensure(1);
  assert.equal(reader.requests, before);
  assert.doesNotMatch(again.log, /rebuilt|built-in text/);
  // A later rebuild keeps the words.
  await within(jobs.refreshIfStale(id(1), RELEASE, quiet, {}, Promise.resolve()));
  assert.ok(count(saved(1), '内') > 390);
});

await test('words dropped from storage before a rebuild are read again at the next play', async () => {
  titles.set(55, siteFiles());
  play(await copy({ zhLines: VIDEO, enLines: VIDEO }));
  await ensure(55);
  assert.equal(meta(55).zh, 'builtin:zh');
  for (const lang of ['zh', 'en']) {
    const key = createHash('sha256').update(`${videoKey(id(55))}|${RELEASE}|`).digest('hex').slice(0, 32);
    unlinkSync(path.join(textDir, `${key}.${lang}.json`));
  }
  await within(jobs.refreshIfStale(id(55), RELEASE, quiet, {}, Promise.resolve()));
  assert.notEqual(meta(55).zh, 'builtin:zh', 'rebuilt without the words');
  await ensure(55);
  assert.equal(meta(55).zh, 'builtin:zh');
});

await test('Chinese inside that runs a second behind the English inside is still put beside its own lines', async () => {
  titles.set(51, siteFiles());
  play(await copy({ zhLines: at(VIDEO, 1, 1000), enLines: VIDEO }));
  await ensure(51);
  const cues = parse(saved(51)).filter((c) => c.text.includes('内'));
  assert.equal(cues.length, 400);
  for (const c of cues) assert.equal(zh.findIndex((l) => c.text.includes(l)), en.findIndex((l) => c.text.includes(l)), c.text);
});

await test('reading waits while a search runs', async () => {
  titles.set(52, siteFiles());
  let release;
  const hold = new Promise((r) => { release = r; });
  titles.set(53, siteFiles().map((f) => ({ ...f, hold })));
  let other = null;
  let later = 0;
  const c = await copy({ zhLines: VIDEO, enLines: VIDEO });
  play(c, {
    make: (n, plain) => async (o, l) => {
      if (other) later++;
      else other = jobs.ensure(id(53), RELEASE, quiet, {}, { prefetch: false });
      return plain(o, l);
    },
  });
  const first = ensure(52);
  await within((async () => { while (!other) await new Promise((r) => setTimeout(r, 5)); })());
  await new Promise((r) => setTimeout(r, 300));
  const during = later;
  release();
  await other;
  await first;
  assert.ok(during <= 1, `${during} requests while a search ran`);
  assert.ok(later > during, 'read on afterwards');
  assert.equal(meta(52).text, 'en+zh');
});

await test('a "this one was wrong" on the Chinese inside leaves it out', async () => {
  await jobs.reportBad(id(1), RELEASE, 'builtin:zh', quiet);
  await within(jobs.rebuildsSettled());
  assert.equal(count(saved(1), '内'), 0);
  assert.ok(count(saved(1), '甲') > 390);
  await jobs.undoReport(id(1), 'builtin:zh', quiet);
});

await test("a site's bilingual file that is right on the video with nearly all the lines stays", async () => {
  titles.set(2, [{ lang: 'en', body: english(VIDEO), release: RELEASE }, { lang: 'zh-cn', body: bilingual(VIDEO.slice(0, 390), '乙') }]);
  play(await copy({ zhLines: VIDEO, enLines: VIDEO }));
  const r = await ensure(2);
  assert.match(r.log, /Inside the video: not used, opensubtitles:2-1 has both languages/);
  assert.equal(meta(2).zh, 'opensubtitles:2-1');
  assert.equal(count(saved(2), '内'), 0);
});

await test('a bilingual file with too few lines, or off the video, does not stop the merge', async () => {
  for (const [n, times] of [[3, VIDEO.slice(0, 370)], [4, at(VIDEO, 1, 3000)]]) {
    titles.set(n, [{ lang: 'en', body: english(VIDEO), release: RELEASE }, { lang: 'zh-cn', body: bilingual(times, '乙'), release: RELEASE }]);
    play(await copy({ zhLines: VIDEO, enLines: VIDEO }));
    await ensure(n);
    assert.equal(meta(n).zh, 'builtin:zh');
    assert.ok(count(saved(n), '内') > 390);
  }
});

await test("both inside stay together when a site's Chinese file covers more lines", async () => {
  titles.set(20, siteFiles());
  play(await copy({ zhLines: VIDEO.slice(0, 360), enLines: VIDEO }));
  await ensure(20);
  assert.equal(meta(20).zh, 'builtin:zh');
});

await test('only Chinese inside: it wins over a site file, unless that covers clearly more lines', async () => {
  titles.set(5, siteFiles());
  play(await copy({ zhLines: VIDEO }));
  const r = await ensure(5);
  assert.equal(meta(5).zh, 'builtin:zh');
  assert.ok(count(saved(5), '内') > 390);
  assert.match(r.log, /Inside the video: Chinese used/);
  // 4% more lines is not clearly more.
  titles.set(6, siteFiles());
  play(await copy({ zhLines: VIDEO.slice(0, 385) }));
  await ensure(6);
  assert.equal(meta(6).zh, 'builtin:zh');
  titles.set(7, siteFiles());
  play(await copy({ zhLines: VIDEO.slice(0, 360) }));
  const s = await ensure(7);
  assert.match(s.log, /opensubtitles:7-1 covers clearly more lines/);
  assert.equal(meta(7).zh, 'opensubtitles:7-1');
  assert.equal(count(saved(7), '内'), 0);
});

await test('only English inside: not even read while a downloaded English file fits the video', async () => {
  titles.set(8, siteFiles());
  play(await copy({ enLines: VIDEO }));
  await ensure(8);
  assert.equal(meta(8).englishFits, true);
  assert.equal(reader.requests, 0);
  assert.equal(count(saved(8), 'Inside.'), 0);
});

await test('only English inside: its words are used when no downloaded English fits', async () => {
  // Another cut: each fifth is 40 s further from the video than the one before.
  const cut = VIDEO.map((c, i) => ({ start: c.start + 5000 + Math.floor(i / 80) * 40000, end: c.end + 5000 + Math.floor(i / 80) * 40000 }));
  titles.set(9, [{ lang: 'en', body: english(cut), release: RELEASE }, { lang: 'zh-cn', body: chinese(VIDEO) }]);
  play(await copy({ enLines: VIDEO }));
  const r = await ensure(9);
  assert.equal(state(9, 'en').usable, true);
  assert.match(r.log, /English reference: builtin:en/);
  assert.match(r.log, /Inside the video: English used/);
  assert.ok(count(saved(9), 'Inside.') > 390);
});

await test('a machine translation is replaced once Chinese is found inside, without translating again', async () => {
  titles.set(10, [{ lang: 'en', body: english(VIDEO), release: RELEASE }]);
  play(await copy({ zhLines: VIDEO }));
  config.translate.deeplKey = 'test:fx';
  calls.translator = 0;
  logged = [];
  assert.equal((await jobs.ensure(id(10), RELEASE, log)).mode, 'translated');
  const translated = calls.translator;
  await within(jobs.textSettled());
  config.translate.deeplKey = '';
  assert.equal(calls.translator, translated);
  assert.deepEqual([meta(10).mode, meta(10).zh], ['merged', 'builtin:zh']);
  assert.doesNotMatch(saved(10), /机器翻译/);
});

await test('nothing is read for a sibling copy, a prefetch or a title that is never translated', async () => {
  titles.set(11, siteFiles());
  play(await copy({ zhLines: VIDEO, source: 'sibling' }));
  await ensure(11);
  assert.equal(reader.requests, 0);

  titles.set(12, siteFiles());
  play(await copy({ zhLines: VIDEO }));
  jobs.neverTranslate.add(id(12).imdbId);
  await ensure(12);
  assert.equal(reader.requests, 0);

  titles.set(13, siteFiles());
  play(await copy({ zhLines: VIDEO }));
  config.prefetchNextEpisode = true;
  const episode = { ...id(13), season: 1, episode: 1 };
  assert.equal(await within(jobs.prefetchNext(episode, 'Mock.Film.S01E01.mkv', quiet)), true);
  config.prefetchNextEpisode = false;
  await within(jobs.textSettled());
  assert.equal(reader.requests, 0);
});

await test('a refused request: a new reader is made after it, and the read goes on', async () => {
  titles.set(14, siteFiles());
  const refused = () => Promise.reject(Object.assign(new Error('refused'), { status: 429 }));
  // Each reader that was refused stays stopped, like src/ruler.js's.
  play(await copy({ zhLines: VIDEO }), { make: (n, read) => (n === 1 ? refused : read) });
  await ensure(14);
  assert.ok(reader.made >= 2);
  assert.equal(meta(14).zh, 'builtin:zh');
});

await test('an unfinished read goes on at the next play, at most 3 tries', async () => {
  titles.set(15, siteFiles());
  const broken = () => Promise.reject(new Error('no connection'));
  const made = await copy({ zhLines: VIDEO });
  play(made, { make: () => broken });
  await ensure(15);
  assert.deepEqual([state(15, 'zh').tries, state(15, 'zh').complete, state(15, 'zh').never], [1, false, false]);
  play(made);
  await ensure(15);
  assert.equal(state(15, 'zh').tries, 2);
  assert.equal(meta(15).zh, 'builtin:zh');

  titles.set(16, siteFiles());
  play(made, { make: () => broken });
  for (let i = 0; i < 3; i++) await ensure(16);
  assert.ok(reader.requests > 0);
  play(made);
  await ensure(16);
  assert.equal(reader.requests, 0);
  assert.equal(state(16, 'zh').tries, 3);
});

await test('every line tried but some requests failed: read again at the next play', async () => {
  titles.set(54, siteFiles());
  const made = await copy({ zhLines: VIDEO, relative: false });
  const places = [...new Set(made.ruler.tracks.find((t) => t.lang === 'zh').events.map((e) => e.clusterPos))];
  const lost = places.filter((_, i) => i % 8 === 4);
  const flaky = (read) => async (o, l) => {
    if (lost.includes(o)) throw new Error('timed out');
    return read(o, l);
  };
  play(made, { make: (n, read) => flaky(read) });
  await ensure(54);
  assert.deepEqual([state(54, 'zh').usable, state(54, 'zh').complete, state(54, 'zh').never], [false, false, false]);
  play(made);
  await ensure(54);
  assert.equal(state(54, 'zh').tries, 2);
  assert.equal(meta(54).zh, 'builtin:zh');
});

await test('nothing read though nothing was refused (another time scale): never again for that copy', async () => {
  titles.set(17, siteFiles());
  play(await copy({ zhLines: VIDEO }), { make: () => async (o, l) => Buffer.alloc(l) });
  await ensure(17);
  assert.equal(state(17, 'zh').never, true);
  await ensure(17);
  assert.equal(state(17, 'zh').tries, 1);
});

await test('a ruler that comes after the subtitle was saved: read and used afterwards', async () => {
  titles.set(19, siteFiles());
  const made = await copy({ zhLines: VIDEO, enLines: VIDEO });
  play(made);
  let open;
  const held = new Promise((r) => { open = r; });
  jobs.useRuler(async () => {
    await held;
    return made.ruler;
  });
  logged = [];
  assert.equal((await jobs.ensure(id(19), RELEASE, log)).ok, true);
  assert.equal(count(saved(19), '内'), 0);
  assert.equal(reader.requests, 0);
  open();
  await within(jobs.textSettled());
  assert.equal(meta(19).zh, 'builtin:zh');
  assert.ok(count(saved(19), '内') > 390);
});

await test('at most 60 files are kept, the oldest go first', async () => {
  const old = new Date(Date.now() - 1e9);
  for (let i = 0; i < 70; i++) {
    const f = path.join(textDir, `${String(i).padStart(32, '0')}.zh.json`);
    writeFileSync(f, '{}');
    utimesSync(f, old, old);
  }
  titles.set(18, siteFiles());
  play(await copy({ zhLines: VIDEO }));
  await ensure(18);
  assert.equal(kept().length, 60);
  assert.ok(state(18, 'zh'));
});

console.log(`\n${passed} passed`);
process.exit(0);
