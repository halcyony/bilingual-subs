// OpenSubtitles login handling against a stubbed fetch(). No network or keys.
// Run: node test/opensubtitles.js
import assert from 'node:assert/strict';

process.env.OPENSUBTITLES_API_KEY = 'test';
process.env.OPENSUBTITLES_USERNAME = 'user';
process.env.OPENSUBTITLES_PASSWORD = 'pass';

let tokens = ['old', 'new']; // handed out by successive logins
let valid = 'old'; // the token the download endpoint accepts
let loginWorks = true;
const calls = { login: 0, download: [] };

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  if (u.pathname.endsWith('/login')) {
    calls.login++;
    if (!loginWorks) return json({ message: 'down' }, 503);
    return json({ token: tokens.shift(), base_url: 'api.opensubtitles.com' });
  }
  if (u.pathname.endsWith('/subtitles')) {
    return json({ data: [{ attributes: { subtitle_id: '1', language: 'en', files: [{ file_id: 11, file_name: 'a.en' }] } }] });
  }
  if (u.pathname.endsWith('/download')) {
    const auth = opts.headers?.Authorization || null;
    calls.download.push(auth);
    if (auth && auth !== `Bearer ${valid}`) return json({ error_code: 'invalid_token', message: 'invalid token', status: 401 }, 401);
    return json({ link: 'https://dl.example/11' });
  }
  if (u.host === 'dl.example') return new Response('1\n00:00:01,000 --> 00:00:02,000\nHello\n');
  throw new Error(`unexpected ${url}`);
};

const { search } = await import('../src/providers/opensubtitles.js');
const out = [];
const log = (l) => out.push(l);
const video = { imdbId: 'tt0111161' };

// 1. Fresh login: the download works with the first token.
let [hit] = await search(video, log);
let files = await hit.download();
assert.equal(files.length, 1);
assert.equal(calls.login, 1);
assert.deepEqual(calls.download, ['Bearer old']);
console.log('ok 1 - download with the login token');

// 2. The token expires while the server keeps running: one 401, a new login,
// and the download is retried with the new token.
valid = 'new';
calls.download = [];
[hit] = await search(video, log);
files = await hit.download();
assert.equal(files.length, 1);
assert.equal(calls.login, 2, 'logged in again');
assert.deepEqual(calls.download, ['Bearer old', 'Bearer new']);
assert.ok(out.some((l) => /login expired, logging in again/.test(l)));
console.log('ok 2 - expired token: logs in again and retries');

// 3. Expired again and the login is down: retried once without a token
// (anonymous downloads still work), not in a loop.
valid = 'none';
loginWorks = false;
calls.download = [];
[hit] = await search(video, log);
files = await hit.download();
assert.equal(files.length, 1);
assert.equal(calls.login, 3);
assert.deepEqual(calls.download, ['Bearer new', null]);
console.log('ok 3 - login down: retried once anonymously');

console.log('\nopensubtitles: 3 passed');
