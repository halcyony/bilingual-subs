// A login to OpenSubtitles that fails once (a network hiccup, or the 429 the
// login answers to a second login in the same second) must not leave the add-on
// anonymous until the next restart: anonymous downloads have a much smaller
// daily quota. Stubbed fetch(), no network or keys.
// Run: node test/bug-a6-opensubtitles-login-stuck.js
import assert from 'node:assert/strict';

process.env.OPENSUBTITLES_API_KEY = 'test';
process.env.OPENSUBTITLES_USERNAME = 'user';
process.env.OPENSUBTITLES_PASSWORD = 'pass';

// Each login call takes the next behaviour: { ok, delay }.
let logins = [];
const calls = { login: 0, download: [] };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  if (u.pathname.endsWith('/login')) {
    calls.login++;
    const b = logins.shift() || { ok: true, delay: 0 };
    await wait(b.delay);
    if (!b.ok) return json({ message: 'Throttle limit reached. Retry later.' }, 429);
    return json({ token: `t${calls.login}`, base_url: 'api.opensubtitles.com' });
  }
  if (u.pathname.endsWith('/subtitles')) {
    return json({ data: [{ attributes: { subtitle_id: '1', language: 'en', files: [{ file_id: 11, file_name: 'a.en' }] } }] });
  }
  if (u.pathname.endsWith('/download')) {
    calls.download.push(opts.headers?.Authorization || null);
    return json({ link: 'https://dl.example/11' });
  }
  if (u.host === 'dl.example') return new Response('1\n00:00:01,000 --> 00:00:02,000\nHello\n');
  throw new Error(`unexpected ${url}`);
};

const realNow = Date.now;
let shift = 0;
Date.now = () => realNow() + shift;

const { search } = await import('../src/providers/opensubtitles.js');
const log = () => {};
const video = { imdbId: 'tt0111161' };

// Two searches at once (an episode and the next one): the first login works,
// the second is throttled and answers last. The working login must stay.
logins = [{ ok: true, delay: 0 }, { ok: false, delay: 30 }];
const [a, b] = await Promise.all([search(video, log), search(video, log)]);
await a[0].download();
assert.equal(calls.download.at(-1), 'Bearer t1', 'a throttled second login threw away the working one');
console.log('ok - a second login at the same time does not undo the first');
