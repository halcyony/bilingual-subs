// v0.26: OpenSubtitles' download links are asked for one by one, so one that
// never comes may not hold up the rest. Mock site. Run: node test/v026-hung-link.js
import assert from 'node:assert/strict';

process.env.OPENSUBTITLES_API_KEY = 'test';
for (const k of ['OPENSUBTITLES_USERNAME', 'OPENSUBTITLES_PASSWORD', 'CACHE_DIR']) process.env[k] = '';
process.env.HTTP_TIMEOUT_MS = '300'; // stands for the 5 s

let hangs = new Set();
const asked = [];
const json = (o) => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  if (u.pathname.endsWith('/subtitles')) {
    const data = u.searchParams.get('languages') === 'en' ? [] : [1, 2, 3, 4, 5].map((n) => ({ attributes: { subtitle_id: n, language: 'zh-cn', files: [{ file_id: n, file_name: `${n}.srt` }] } }));
    return json({ data });
  }
  if (u.pathname.endsWith('/download')) {
    const n = JSON.parse(opts.body).file_id;
    asked.push(n);
    if (hangs.has(n)) return new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
    return json({ link: `https://dl.example/${n}` });
  }
  return new Response('file');
};
const { search } = await import('../src/providers/opensubtitles.js');
const found = await search({ imdbId: 'tt0000001' }, () => {});
assert.equal(found.length, 5);
const all = async () => {
  asked.length = 0;
  return (await Promise.allSettled(found.map((f) => f.download()))).map((r) => r.status === 'fulfilled');
};

hangs = new Set([1]);
assert.deepEqual(await all(), [false, true, true, true, true], 'the links behind one that never came still arrive');
hangs = new Set([1, 3]);
assert.deepEqual(await all(), [false, true, false, true, true], 'two, but not in a row');
hangs = new Set([1, 2, 3, 4, 5]);
const started = Date.now();
assert.deepEqual(await all(), [false, false, false, false, false]);
assert.deepEqual(asked, [1, 2], 'after two in a row the others are not asked for');
assert.ok(Date.now() - started < 4000);

// A while later one tries again.
const now = Date.now;
Date.now = () => now() + 61000;
hangs = new Set();
assert.deepEqual(await all(), [true, true, true, true, true]);
console.log('v026-hung-link: all assertions passed');
