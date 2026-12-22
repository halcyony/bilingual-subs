// A restart does not lose searches: SIGTERM waits for them, and what is left
// is started again. Runs the real server with mocked sources. Run: node test/restart.js
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-restart-'));
Object.assign(process.env, {
  DATA_DIR: DATA,
  CACHE_DIR: path.join(DATA, 'cache'),
  RESULTS_DIR: path.join(DATA, 'results'),
  LOGS_DIR: path.join(DATA, 'logs'),
  HOST: '127.0.0.1',
  ADDON_TOKEN: '',
  PUBLIC_URL: '',
  GIT_COMMIT: '',
  ZHSUB_URL: '',
  ANSWER_WAIT_MS: '100',
  PREFETCH_NEXT_EPISODE: 'false',
});
for (const k of ['OPENSUBTITLES_API_KEY', 'SUBDL_API_KEY', 'ASSRT_TOKEN', 'DEEPL_API_KEY', 'ANTHROPIC_API_KEY', 'WYZIE_API_KEY', 'SUBSOURCE_API_KEY']) process.env[k] = '';
mkdirSync(process.env.RESULTS_DIR, { recursive: true });
mkdirSync(process.env.LOGS_DIR, { recursive: true });
mkdirSync(process.env.CACHE_DIR, { recursive: true });
// A fresh anime id list keeps the server from downloading one.
writeFileSync(path.join(process.env.CACHE_DIR, 'anime-list-full.json'), '[]');

const { jobKey } = await import('../src/jobs.js');

const here = path.dirname(fileURLToPath(import.meta.url));
const notesFile = path.join(process.env.LOGS_DIR, 'searching.json');
const notes = () => {
  try {
    return JSON.parse(readFileSync(notesFile, 'utf8'));
  } catch {
    return null;
  }
};
const imdb = (n) => `tt${String(n).padStart(7, '0')}`;
const video = (n) => ({ imdbId: imdb(n), season: null, episode: null });
const saved = (n, filename = null) => existsSync(path.join(process.env.RESULTS_DIR, `${jobKey(video(n), filename)}.srt`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, what) => {
  for (let i = 0; i < 300 && !fn(); i++) await sleep(20);
  assert.ok(fn(), `timed out waiting for ${what}`);
};
const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});

const children = new Set();
async function start(holdMs = 0) {
  const port = await freePort();
  const child = spawn(process.execPath, ['--import', `file://${path.join(here, 'restart-mock.js')}`, path.join(here, '..', 'bin', 'server.js')], {
    env: { ...process.env, PORT: String(port), HOLD_MS: String(holdMs) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.add(child);
  const server = { child, out: '', base: `http://127.0.0.1:${port}` };
  child.stdout.on('data', (d) => { server.out += d; });
  child.stderr.on('data', (d) => { server.out += d; });
  server.exited = new Promise((r) => child.on('exit', (code, signal) => r({ code, signal })));
  await until(() => server.out.includes('this machine:'), 'the server to start');
  server.stop = async (signal = 'SIGTERM') => {
    const from = Date.now();
    child.kill(signal);
    const end = await server.exited;
    return { ...end, ms: Date.now() - from };
  };
  return server;
}
const ask = (server, n, extra = '') => fetch(`${server.base}/subtitles/movie/${imdb(n)}${extra}.json`, { headers: { connection: 'close' } }).then((r) => r.json());
const resumedLines = (server) => server.out.split('\n').filter((l) => l.includes('resuming the search'));

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};

try {
  await test('with nothing running, SIGTERM exits at once', async () => {
    const s = await start();
    const end = await s.stop();
    assert.equal(end.code, 0);
    assert.ok(end.ms < 1500, `${end.ms} ms`);
  });

  await test('SIGTERM waits for a running search, which is saved, then exits', async () => {
    const s = await start(1500);
    await ask(s, 1);
    await until(() => notes()?.length === 1, 'the note');
    assert.equal(saved(1), false);
    const end = await s.stop();
    assert.equal(end.code, 0);
    assert.ok(end.ms < 7000, `${end.ms} ms`);
    assert.equal(saved(1), true);
    assert.deepEqual(notes(), []);
  });

  await test('a search that does not finish: exit after 8 s, the note stays; the next start runs it again, once', async () => {
    let s = await start(60000);
    await ask(s, 2, '/filename=Film.mkv&videoHash=8e245d9679d31e12&videoSize=99');
    await until(() => notes()?.length === 1, 'the note');
    const end = await s.stop();
    assert.equal(end.code, 0);
    assert.ok(end.ms > 7000 && end.ms < 9500, `${end.ms} ms`);
    const [note] = notes();
    assert.deepEqual([note.video.imdbId, note.filename, note.videoHash, note.videoSize, note.resumed], [imdb(2), 'Film.mkv', '8e245d9679d31e12', 99, false]);
    s = await start();
    await until(() => saved(2, 'Film.mkv') && notes()?.length === 0, 'the resumed search');
    await until(() => resumedLines(s).length >= 1, 'the resume lines'); // the log arrives after the file
    assert.equal(resumedLines(s).length, 1);
    assert.ok(s.out.includes('Video hash: 8e245d9679d31e12 (99 bytes)'), 'hash and size kept');
    await s.stop();
  });

  await test('a search resumed once is not resumed again', async () => {
    writeFileSync(notesFile, JSON.stringify([{ video: video(3), filename: null, at: Date.now(), resumed: false }]));
    let s = await start(60000);
    await until(() => notes()?.[0]?.resumed === true, 'the note marked as resumed');
    await s.stop('SIGKILL'); // a crash
    assert.equal(notes().length, 1);
    s = await start();
    await until(() => notes()?.length === 0, 'the file cleared');
    assert.equal(resumedLines(s).length, 0);
    assert.equal(saved(3), false);
    await s.stop();
  });

  await test('at most 5, none older than 30 minutes; a broken file is ignored', async () => {
    const note = (n, age) => ({ video: video(n), filename: null, at: Date.now() - age, resumed: false });
    writeFileSync(notesFile, JSON.stringify([note(4, 31 * 60 * 1000), ...[5, 6, 7, 8, 9, 10, 11].map((n) => note(n, n * 1000)), { at: Date.now() }]));
    let s = await start();
    await until(() => notes()?.length === 0, 'the resumed searches');
    await until(() => resumedLines(s).length >= 5, 'the resume lines'); // the log arrives after the file
    assert.equal(resumedLines(s).length, 5);
    assert.deepEqual([4, 5, 6, 7, 8, 9, 10, 11].map((n) => saved(n)), [false, true, true, true, true, true, false, false]);
    await s.stop();
    writeFileSync(notesFile, '[{"video":');
    s = await start();
    await until(() => notes()?.length === 0, 'the broken file replaced');
    assert.equal((await fetch(`${s.base}/health`)).status, 200);
    assert.equal(resumedLines(s).length, 0);
    await s.stop();
  });

  await test('a resumed search of a never-translated title stays marked so', async () => {
    writeFileSync(notesFile, JSON.stringify([{ video: video(12), filename: null, at: Date.now(), noTranslate: true }]));
    const s = await start(60000);
    await until(() => notes()?.[0]?.resumed === true, 'the resumed note');
    assert.equal(notes()[0].noTranslate, true);
    await s.stop('SIGKILL');
  });

  await test('a "try next" search is noted beside the main one and resumed once', async () => {
    const link = (s, n) => fetch(`${s.base}/sub/${imdb(n)}/_/Chinese-English.next.zh.srt`, { headers: { connection: 'close' } }).catch(() => {});
    writeFileSync(notesFile, '[]');
    let s = await start(60000);
    await ask(s, 14);
    link(s, 14);
    await until(() => notes()?.length === 2, 'both notes');
    assert.deepEqual(notes().map((n) => n.kind || 'main').sort(), ['main', 'next']);
    await s.stop('SIGKILL');
    s = await start(60000);
    await until(() => notes()?.length === 2 && notes().every((n) => n.resumed), 'both resumed');
    await until(() => resumedLines(s).length >= 2, 'the resume lines'); // the log arrives after the file
    assert.equal(resumedLines(s).length, 2);
    await s.stop('SIGKILL');
    s = await start();
    await until(() => notes()?.length === 0, 'the file cleared');
    assert.equal(resumedLines(s).length, 0);
    await s.stop();
    // alone, with no main result yet: it runs through to the end
    writeFileSync(notesFile, JSON.stringify([{ kind: 'next', video: video(15), filename: null, at: Date.now(), resumed: false }]));
    s = await start();
    await until(() => saved(15) && existsSync(path.join(process.env.RESULTS_DIR, `${jobKey(video(15), null)}.next.fail.json`)), 'the resumed search');
    await until(() => notes()?.length === 0, 'the note removed');
    await s.stop();
  });

  await test('importing the server resumes nothing', async () => {
    const text = JSON.stringify([{ video: video(13), filename: null, at: Date.now() }]);
    writeFileSync(notesFile, text);
    await import('../bin/server.js');
    await sleep(200);
    assert.equal(readFileSync(notesFile, 'utf8'), text);
  });
} finally {
  for (const c of children) c.kill('SIGKILL');
}

console.log(`\n${passed} passed`);
process.exit(0);
