// A login to OpenSubtitles that failed once (the site was down for a moment)
// is tried again later, instead of the add-on staying anonymous (a much
// smaller daily download quota) until the next restart.
// Stubbed fetch(), no network or keys. Run: node test/bug-a6-opensubtitles-login-retry.js
import assert from 'node:assert/strict';

process.env.OPENSUBTITLES_API_KEY = 'test';
process.env.OPENSUBTITLES_USERNAME = 'user';
process.env.OPENSUBTITLES_PASSWORD = 'pass';

let loginWorks = false;
const calls = { login: 0, download: [] };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  if (u.pathname.endsWith('/login')) {
    calls.login++;
    if (!loginWorks) return json({ message: 'down' }, 503);
    return json({ token: 'tok', base_url: 'api.opensubtitles.com' });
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

// The login is down at the first search: anonymous for now.
let [hit] = await search(video, log);
await hit.download();
assert.deepEqual(calls.download, [null]);

// The site is back. A day later the add-on is still running.
loginWorks = true;
shift = 24 * 3600 * 1000;
[hit] = await search(video, log);
await hit.download();
assert.equal(calls.download.at(-1), 'Bearer tok', 'still anonymous a day after one failed login');
console.log('ok - a failed login is tried again later');
