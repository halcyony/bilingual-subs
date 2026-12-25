// The video's own subtitle times in the search (v0.20-M4): which English file
// becomes the reference, the check of the finished subtitle, a ruler that comes
// late, and nothingRuns(). Stand-ins for findRuler, the real src/measure.js,
// mock sites, no network. Run: node test/ruled.js
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-ruled-'));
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
const { run } = await import('../src/pipeline.js');
const jobs = await import('../src/jobs.js');

const zh = ['你好，我们走吧。', '这个地方真的很安静。', '他说他会回来的。', '希望是一件好事。'];
const en = ['Hello, let us go.', 'This place is really quiet.', 'He said he would come back.', 'Hope is a good thing.'];

// The video's own lines.
const video = (n = 400) => {
  let t = 5000;
  return Array.from({ length: n }, (_, i) => {
    const start = t;
    const dur = 1200 + ((i * 7919) % 2500);
    t += dur + 300 + ((i * 104729) % 4000);
    return { start, end: start + dur };
  });
};
// Lines of some other title.
const otherTitle = (n = 380) => {
  let t = 12000;
  return Array.from({ length: n }, (_, i) => {
    const start = t;
    const dur = 700 + ((i * 3571) % 3300);
    t += dur + 200 + ((i * 7477) % 9000);
    return { start, end: start + dur };
  });
};
const VIDEO = video();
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

// A ruler as src/ruler.js returns it. `pictures`: one event to show a line and
// one to clear it, no durations.
const ruler = (times = VIDEO, { source = 'own', pictures = false } = {}) => {
  const events = pictures
    ? times.flatMap((c) => [{ startMs: c.start, endMs: null }, { startMs: c.end, endMs: null }])
    : times.map((c) => ({ startMs: c.start, endMs: c.end }));
  const track = { n: 1, lang: 'en', kind: pictures ? 'picture' : 'text', events };
  return { track, tracks: [track], source, fps: 24, durationMs: times.at(-1).end + 5000, file: 'Mock.mkv' };
};
const finder = (result, wait = null) => {
  const find = async (v, o) => {
    find.calls.push({ video: v, ...o });
    await wait;
    return result;
  };
  find.calls = [];
  return find;
};

const gate = () => {
  let open;
  const wait = new Promise((r) => { open = r; });
  return { wait, open };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const within = (p, ms = 20000) => {
  let timer;
  return Promise.race([p, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`still waiting after ${ms} ms`)), ms); })]).finally(() => clearTimeout(timer));
};
const id = (n) => ({ imdbId: `tt${String(n).padStart(7, '0')}`, season: null, episode: null });
const go = async (n, find, extra = {}) => {
  const lines = [];
  const result = await run({ ...id(n), release: RELEASE, translate: false, findRuler: find, log: (l) => lines.push(l), ...extra });
  return { ...result, log: lines.join('\n') };
};
// How far, at most, the Chinese lines of a finished SRT start from a line of
// the video (the share of lines further than 0.3 s).
const off = (text, times = VIDEO) => {
  const cues = parse(text, 'x.srt').filter((c) => /[\u4e00-\u9fff]/.test(c.text));
  const far = cues.filter((c) => !times.some((t) => Math.abs(t.start - c.start) <= 300));
  return far.length / cues.length;
};

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};

await test('a drifting reference that release names prefer loses to one that is right on the video', async () => {
  const drift = at(VIDEO, 25 / 24);
  titles.set(1, [
    { lang: 'en', body: english(drift, ' Drifting.'), release: RELEASE },
    { lang: 'en', body: english(VIDEO) },
    { lang: 'zh-cn', body: chinese(drift), release: RELEASE },
  ]);
  const without = await go(1, finder(null));
  assert.equal(without.reference.id, 'opensubtitles:1-0');
  assert.equal(without.timing, null);
  assert.ok(off(without.srt) > 0.7);
  assert.match(without.log, /Timing: ruler none/);
  const find = finder(ruler());
  const r = await go(1, find, { videoSize: 123 });
  assert.equal(r.reference.id, 'opensubtitles:1-1');
  assert.ok(off(r.srt) < 0.02, `off ${off(r.srt)}`);
  assert.equal(r.timing.ok, true);
  assert.equal(r.timing.ruler, 'own');
  assert.equal(r.timing.speed, 1);
  assert.equal(r.timing.points.length, 5);
  assert.ok(r.timing.share > 0.9);
  assert.match(r.log, /Timing: ruler own, share [\d.]+%, points( -?[\d.]+){5} s: right/);
  assert.deepEqual([find.calls.length, find.calls[0].filename, find.calls[0].videoSize, find.calls[0].budgetMs], [1, RELEASE, 123, 30000]);
});

await test('the only English file drifts: it is corrected and stays the reference', async () => {
  const drift = at(VIDEO, 25 / 24);
  titles.set(2, [{ lang: 'en', body: english(drift), release: RELEASE }, { lang: 'zh-cn', body: chinese(drift) }]);
  const r = await go(2, finder(ruler()));
  assert.match(r.log, /fits the video \(share .*speed 0\.9600\)/);
  assert.ok(off(r.srt) < 0.02, `off ${off(r.srt)}`);
  assert.equal(r.timing.ok, true);
});

await test('a picture track as the ruler works the same', async () => {
  const shifted = at(VIDEO, 1, 3000);
  titles.set(3, [{ lang: 'en', body: english(shifted), release: RELEASE }, { lang: 'zh-cn', body: chinese(shifted) }]);
  const r = await go(3, finder(ruler(VIDEO, { pictures: true })));
  assert.ok(off(r.srt) < 0.02, `off ${off(r.srt)}`);
  assert.equal(r.timing.ok, true);
});

await test("no English fits: the video's own lines are the reference, for the English too", async () => {
  // Most of this file is 5 s late, the rest 40 s: no one correction helps.
  const cut = jump(at(VIDEO, 1, 5000), 0.55, 1, 35000);
  titles.set(4, [{ lang: 'en', body: english(cut), release: RELEASE }, { lang: 'zh-cn', body: chinese(at(VIDEO, 1, 4000)) }]);
  const r = await go(4, finder(ruler()));
  assert.match(r.log, /No English file fits the video: aligning to the video's own lines, opensubtitles:4-0 too/);
  assert.ok(off(r.srt) < 0.05, `off ${off(r.srt)}`);
  assert.equal(r.timing.ok, true);
  assert.equal(r.mode, 'merged');
});

await test("no English at all: the Chinese is aligned to the video's own lines", async () => {
  titles.set(14, [{ lang: 'zh-cn', body: chinese(at(VIDEO, 1, 4000)) }]);
  const r = await go(14, finder(ruler()));
  assert.equal(r.mode, 'chinese-only');
  assert.ok(off(r.srt) < 0.02, `off ${off(r.srt)}`);
  assert.equal(r.timing.ok, true);
});

await test('a Chinese file with a jump ends on the video', async () => {
  titles.set(5, [{ lang: 'en', body: english(VIDEO), release: RELEASE }, { lang: 'zh-cn', body: chinese(jump(VIDEO, 0.7, 1, 6000)) }]);
  const r = await go(5, finder(ruler()));
  assert.ok(off(r.srt) < 0.02, `off ${off(r.srt)}`);
  assert.equal(r.timing.ok, true);
});

const LONG = video(1200);

await test("a finished subtitle with a stretch that is off is aligned to the video's own lines", async () => {
  // Too little of the file for the aligner to call it anything but in sync, so
  // the bilingual file is kept as it is; one of the five points is off.
  titles.set(6, [{ lang: 'en', body: english(LONG), release: PLAIN }, { lang: 'zh-cn', body: bilingual(jump(LONG, 0.455, 0.545, 900)), release: RELEASE }]);
  const r = await go(6, finder(ruler(LONG)));
  assert.match(r.log, /Corrected to the video's own times/);
  assert.equal(r.timing.ok, true);
  assert.ok(off(r.srt, LONG) < 0.02, `off ${off(r.srt, LONG)}`);
});

await test('a file that stays off gives the next Chinese file its turn', async () => {
  // A stretch with lines early and late by turns: no alignment can put it right.
  const mixed = LONG.map((c, i) => (i >= 546 && i < 654 ? { start: c.start + [800, -700][i % 2], end: c.end + [800, -700][i % 2] } : c));
  titles.set(13, [
    { lang: 'en', body: english(LONG), release: PLAIN },
    { lang: 'zh-cn', body: bilingual(mixed), release: RELEASE },
    { lang: 'zh-cn', body: bilingual(LONG, '乙') },
  ]);
  assert.equal((await go(13, finder(null))).chosen.id, 'opensubtitles:13-1');
  const r = await go(13, finder(ruler(LONG)));
  assert.match(r.log, /opensubtitles:13-1: not right on the video/);
  assert.equal(r.chosen.id, 'opensubtitles:13-2');
  assert.equal(r.timing.ok, true);
});

await test("a ruler of another title is not believed: nothing is moved, and the timing says it is not right", async () => {
  titles.set(7, [{ lang: 'en', body: english(at(VIDEO, 1, 800)), release: RELEASE }, { lang: 'zh-cn', body: chinese(at(VIDEO, 1, 800)) }]);
  const without = await go(7, finder(null));
  const r = await go(7, finder(ruler(otherTitle())));
  assert.equal(r.srt, without.srt);
  assert.equal(r.timing.ok, false);
  assert.ok(r.timing.share < 0.75);
  assert.equal(r.timing.speed, 1);
  assert.ok(r.timing.points.every((p) => p.offMs === null));
  assert.doesNotMatch(r.log, /Corrected to the video/);
});

await test('a ruler that fails leaves the result as it is; a sibling is named as one', async () => {
  titles.set(8, [{ lang: 'en', body: english(VIDEO), release: RELEASE }, { lang: 'zh-cn', body: chinese(VIDEO) }]);
  const r = await go(8, async () => { throw new TypeError('https://private.example/secret'); });
  assert.equal(r.timing, null);
  assert.ok(off(r.srt) < 0.02);
  assert.match(r.log, /ruler: failed \(TypeError\)/);
  assert.doesNotMatch(r.log, /private/);
  const s = await go(8, finder(ruler(VIDEO, { source: 'sibling' })));
  assert.equal(s.timing.ruler, 'sibling');
  assert.match(s.log, /Timing: ruler sibling/);
  // Too few lines to go by.
  const few = await go(8, finder(ruler(VIDEO.slice(0, 5))));
  assert.equal(few.timing, null);
});

await test('no ruler is looked for without AIOStreams or from the download cache only', async () => {
  const lines = [];
  const r = await run({ ...id(8), release: RELEASE, translate: false, log: (l) => lines.push(l) });
  assert.equal(r.timing, null);
  assert.doesNotMatch(lines.join('\n'), /ruler|Timing: /i);
  const find = finder(ruler());
  await go(8, find, { cacheOnly: true }).catch(() => {});
  assert.equal(find.calls.length, 0);
});

await test('a translation is timed against the video too', async () => {
  config.translate.deeplKey = 'test:fx';
  titles.set(9, [{ lang: 'en', body: english(at(VIDEO, 25 / 24)), release: RELEASE }]);
  const r = await go(9, finder(ruler()), { translate: true });
  config.translate.deeplKey = '';
  assert.equal(r.mode, 'translated');
  assert.equal(r.timing.ok, true);
  assert.ok(off(r.srt) < 0.02, `off ${off(r.srt)}`);
  assert.match(r.srt, /机器翻译/);
});

await test('a ruler that never comes costs a viewer 3 s at most; without a viewer it is waited for', async () => {
  titles.set(10, [{ lang: 'en', body: english(VIDEO), release: RELEASE }, { lang: 'zh-cn', body: chinese(VIDEO) }]);
  let t = Date.now();
  await go(10, finder(null), { mayLeave: true });
  const plain = Date.now() - t;
  const held = gate();
  t = Date.now();
  const r = await go(10, finder(ruler(), held.wait), { mayLeave: true });
  const took = Date.now() - t;
  assert.ok(took >= 2900 && took < plain + 3600, `took ${took} ms, ${plain} ms without`);
  assert.equal(r.timing, null);
  assert.match(r.log, /ruler not read yet/);
  held.open();
  const verdict = await within(r.late);
  assert.deepEqual([verdict.rebuild, verdict.timing.ok], [false, true]);

  const later = gate();
  const all = go(10, finder(ruler(), later.wait));
  setTimeout(later.open, 3600);
  assert.equal((await within(all)).timing.ok, true);
});

await test('late: a subtitle that is off, or a reference that fits better, asks for a rebuild', async () => {
  const drift = at(VIDEO, 25 / 24);
  titles.set(11, [{ lang: 'en', body: english(drift), release: RELEASE }, { lang: 'zh-cn', body: chinese(drift) }]);
  const held = gate();
  const r = await go(11, finder(ruler(), held.wait), { mayLeave: true, rulerWaitMs: 50 });
  held.open();
  const verdict = await within(r.late);
  assert.deepEqual([verdict.rebuild, verdict.timing.ok, verdict.ruler.source], [true, false, 'own']);

  // The bilingual file is right as it is, but the reference it was scored
  // against is from another cut while a second English file fits.
  titles.set(12, [
    { lang: 'en', body: english(jump(VIDEO, 0.8, 1, 4000), ' Other cut.'), release: 'Mock.Film.1999.BluRay' },
    { lang: 'en', body: english(VIDEO) },
    { lang: 'zh-cn', body: bilingual(VIDEO), release: RELEASE },
  ]);
  const second = gate();
  const s = await go(12, finder(ruler(), second.wait), { mayLeave: true, rulerWaitMs: 50 });
  assert.equal(s.reference.id, 'opensubtitles:12-0');
  second.open();
  const better = await within(s.late);
  assert.deepEqual([better.rebuild, better.timing.ok], [true, true]);
  assert.match((await go(12, finder(ruler()))).log, /English reference: opensubtitles:12-1 /);
});

// ---- jobs.js ----

const quiet = () => {};
const file = (n, ext = 'srt') => path.join(process.env.RESULTS_DIR, `${jobs.jobKey(id(n), RELEASE)}.${ext}`);
const meta = (n) => JSON.parse(readFileSync(file(n, 'meta.json'), 'utf8'));
// Until no follow-up of this title is under way.
const settled = async (n) => {
  await within((async () => {
    while (jobs.stillImproving(id(n), RELEASE)) await sleep(20);
  })());
};

await test('jobs: the timing is saved with the result, also for a title that is never translated', async () => {
  titles.set(20, [{ lang: 'en', body: english(VIDEO), release: RELEASE }, { lang: 'zh-cn', body: chinese(VIDEO) }]);
  jobs.useRuler(finder(ruler()));
  jobs.neverTranslate.add(id(20).imdbId);
  assert.equal((await jobs.ensure(id(20), RELEASE, quiet)).ok, true);
  assert.equal(meta(20).timing.ok, true);
  assert.equal((await jobs.savedMode(id(20), RELEASE)).timing.ruler, 'own');
});

await test('jobs: a late ruler and a right subtitle: only the timing is written', async () => {
  titles.set(21, [{ lang: 'en', body: english(VIDEO), release: RELEASE }, { lang: 'zh-cn', body: chinese(VIDEO) }]);
  const held = gate();
  const find = finder(ruler(), held.wait);
  jobs.useRuler(find);
  const lines = [];
  await jobs.ensure(id(21), RELEASE, (l) => lines.push(l));
  const before = readFileSync(file(21), 'utf8');
  assert.deepEqual([meta(21).timing, meta(21).degraded], [null, true]);
  assert.equal(jobs.stillImproving(id(21), RELEASE), true);
  held.open();
  await settled(21);
  assert.deepEqual([meta(21).timing.ok, meta(21).degraded, meta(21).clean], [true, false, true]);
  assert.equal(readFileSync(file(21), 'utf8'), before);
  assert.equal(find.calls.length, 1);
  assert.doesNotMatch(lines.join('\n'), /rebuilt/);
});

await test('jobs: a late ruler and a subtitle that is off: built once more, with that ruler', async () => {
  const drift = at(VIDEO, 25 / 24);
  titles.set(22, [{ lang: 'en', body: english(drift), release: RELEASE }, { lang: 'zh-cn', body: chinese(drift) }]);
  const held = gate();
  const find = finder(ruler(), held.wait);
  jobs.useRuler(find);
  const lines = [];
  await jobs.ensure(id(22), RELEASE, (l) => lines.push(l));
  assert.ok(off(readFileSync(file(22), 'utf8')) > 0.7);
  held.open();
  await settled(22);
  assert.ok(off(readFileSync(file(22), 'utf8')) < 0.02);
  assert.equal(meta(22).timing.ok, true);
  assert.equal(find.calls.length, 1);
  assert.match(lines.join('\n'), /saved subtitle rebuilt/);
});

await test('jobs: a subtitle right on the video is not replaced by one that is not known to be', async () => {
  jobs.useRuler(finder(null));
  const before = readFileSync(file(22), 'utf8');
  const r = await jobs.searchAgain(id(22), RELEASE, quiet);
  assert.equal(r.saved, false);
  assert.equal(readFileSync(file(22), 'utf8'), before);
});

await test('jobs: a prefetched episode with a late ruler gets its timing afterwards', async () => {
  titles.set(23, [{ lang: 'en', body: english(VIDEO) }, { lang: 'zh-cn', body: chinese(VIDEO) }]);
  const held = gate();
  jobs.useRuler(finder(ruler(), held.wait));
  config.prefetchNextEpisode = true;
  const episode = { ...id(23), season: 1, episode: 1 };
  const next = { ...episode, episode: 2 };
  const name = 'Mock.Film.S01E02.mkv';
  const t = Date.now();
  assert.equal(await within(jobs.prefetchNext(episode, 'Mock.Film.S01E01.mkv', quiet)), true);
  assert.ok(Date.now() - t < 10000);
  config.prefetchNextEpisode = false;
  assert.equal((await jobs.savedMode(next, name)).timing, null);
  held.open();
  await within(jobs.nothingRuns());
  assert.equal((await jobs.savedMode(next, name)).timing.ok, true);
});

// A translation saved before the ruler came; `after` runs once the ruler has
// arrived and the follow-up has ended.
const lateTranslation = async (n, englishTimes, rulerTimes = VIDEO) => {
  titles.set(n, [{ lang: 'en', body: english(englishTimes), release: RELEASE }]);
  const held = gate();
  jobs.useRuler(finder(ruler(rulerTimes), held.wait));
  config.translate.deeplKey = 'test:fx';
  Object.assign(calls, { downloads: 0, translator: 0 });
  const lines = [];
  assert.equal((await jobs.ensure(id(n), RELEASE, (l) => lines.push(l))).mode, 'translated');
  const before = readFileSync(file(n), 'utf8');
  // One translation (DeepL takes it in batches) and one download.
  assert.ok(calls.translator > 0);
  assert.equal(calls.downloads, 1);
  const early = { ...calls };
  held.open();
  await settled(n);
  config.translate.deeplKey = '';
  // Nothing is translated or downloaded after the ruler came.
  assert.deepEqual(calls, early);
  return { before, saved: readFileSync(file(n), 'utf8'), log: lines.join('\n') };
};

for (const [n, what, times] of [[40, 'a shift', at(VIDEO, 1, 3000)], [41, 'the speed', at(VIDEO, 25 / 24)]]) {
  await test(`jobs: a translation off by ${what} is corrected when the ruler comes late, without translating again`, async () => {
    const r = await lateTranslation(n, times);
    assert.ok(off(r.before) > 0.7);
    assert.ok(off(r.saved) < 0.02, `off ${off(r.saved)}`);
    assert.match(r.saved, /机器翻译/);
    const m = meta(n);
    assert.deepEqual([m.timing.ok, m.mode, m.degraded, m.clean], [true, 'translated', true, false]);
    assert.equal(existsSync(file(n, 'alt.srt')), false);
    // The same file as when the ruler is there in time.
    config.translate.deeplKey = 'test:fx';
    assert.equal(r.saved, (await go(n, finder(ruler()), { translate: true })).srt);
    config.translate.deeplKey = '';
  });
}

await test('jobs: a late translation that cannot be helped stays as it is, marked not right', async () => {
  const r = await lateTranslation(42, VIDEO, otherTitle());
  assert.equal(r.saved, r.before);
  assert.equal(meta(42).timing.ok, false);
  assert.doesNotMatch(r.log, /keeping the saved subtitle|moved to the video/);
});

await test('jobs: a late translation does not touch a subtitle saved meanwhile', async () => {
  const episode = { ...id(43), season: 1, episode: 2 };
  const name = 'Mock.Film.S01E02.mkv';
  const saved = () => readFileSync(path.join(process.env.RESULTS_DIR, `${jobs.jobKey(episode, name)}.srt`), 'utf8');
  titles.set(43, [{ lang: 'en', body: english(at(VIDEO, 1, 3000)) }]);
  const held = gate();
  jobs.useRuler(finder(ruler(), held.wait));
  config.translate.deeplKey = 'test:fx';
  assert.equal((await jobs.ensure(episode, name, quiet)).mode, 'translated');
  config.translate.deeplKey = '';
  // Gone (housekeeping), and made anew by a prefetch once there is Chinese.
  rmSync(path.join(process.env.RESULTS_DIR, `${jobs.jobKey(episode, name)}.srt`));
  titles.get(43).push({ lang: 'zh-cn', body: chinese(at(VIDEO, 1, 3000)) });
  jobs.useRuler(finder(null));
  config.prefetchNextEpisode = true;
  assert.equal(await within(jobs.prefetchNext({ ...episode, episode: 1 }, 'Mock.Film.S01E01.mkv', quiet)), true);
  config.prefetchNextEpisode = false;
  const after = saved();
  held.open();
  await within(jobs.nothingRuns());
  assert.equal(saved(), after);
  assert.equal((await jobs.savedMode(episode, name)).timing, null);
});

await test('jobs: nothingRuns() waits for a search, a prefetch and a rebuild under way', async () => {
  jobs.useRuler(finder(null));
  const files = (hold) => [{ lang: 'en', body: english(VIDEO), hold }, { lang: 'zh-cn', body: chinese(VIDEO) }];
  await within(jobs.nothingRuns(), 1000);
  const waits = async () => {
    let done = false;
    const p = jobs.nothingRuns().then(() => { done = true; });
    await sleep(300);
    return { done: () => done, p };
  };

  const search = gate();
  titles.set(30, files(search.wait));
  const job = jobs.ensure(id(30), RELEASE, quiet);
  let w = await waits();
  assert.equal(w.done(), false, 'a search');
  search.open();
  await within(w.p);
  assert.equal((await job).ok, true);

  const pre = gate();
  titles.set(31, files(pre.wait));
  config.prefetchNextEpisode = true;
  const prefetched = jobs.prefetchNext({ ...id(31), season: 1, episode: 1 }, 'Mock.Film.S01E01.mkv', quiet);
  w = await waits();
  assert.equal(w.done(), false, 'a prefetch');
  pre.open();
  await within(w.p);
  assert.equal(await prefetched, true);
  config.prefetchNextEpisode = false;

  const rebuild = gate();
  titles.set(30, files(rebuild.wait));
  const again = jobs.refreshIfStale(id(30), RELEASE, quiet, {}, Promise.resolve());
  w = await waits();
  assert.equal(w.done(), false, 'a rebuild');
  rebuild.open();
  await within(w.p);
  await again;
});

console.log(`\n${passed} passed`);
process.exit(0);
