// Checks for the parts that talk to the network, the disk and the OS:
// timeouts, retries, the download cache, housekeeping and the server itself.
// Uses a local HTTP server and temp folders only. Run: node test/robustness.js
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync, readFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-data-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
process.env.LOG_MAX_BYTES = '100';

const { getBuffer, getJson } = await import('../src/http.js');
const { runProcess } = await import('../src/align.js');
const { cached } = await import('../src/cache.js');
const { housekeeping } = await import('../src/housekeeping.js');

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};
const DAY = 24 * 3600 * 1000;
const age = (file, days) => {
  const t = new Date(Date.now() - days * DAY);
  utimesSync(file, t, t);
};

// A local server whose behaviour each test sets.
let handler = (req, res) => res.end('ok');
const hits = [];
const srv = http.createServer((req, res) => {
  hits.push(`${req.method} ${req.url}`);
  handler(req, res);
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;

await test('a download that stalls after the headers times out', async () => {
  handler = (req, res) => {
    res.writeHead(200, { 'content-type': 'application/octet-stream' });
    res.write('abc'); // never finished
  };
  const started = Date.now();
  await assert.rejects(getBuffer(`${base}/stall`, { timeoutMs: 400 }), /timed out/);
  assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`);
});

await test('a GET is retried once after a 5xx; a POST is not', async () => {
  let n = 0;
  handler = (req, res) => {
    n++;
    if (n === 1) {
      res.writeHead(502);
      res.end('bad gateway');
    } else {
      res.setHeader('content-type', 'application/json');
      res.end('{"ok":true}');
    }
  };
  assert.deepEqual(await getJson(`${base}/flaky`), { ok: true });
  assert.equal(n, 2);
  n = 0;
  handler = (req, res) => {
    n++;
    res.writeHead(502);
    res.end('bad gateway');
  };
  await assert.rejects(getJson(`${base}/post`, { method: 'POST', body: '{}' }), /HTTP 502/);
  assert.equal(n, 1);
});

await test('a hung aligner process is killed', async () => {
  const started = Date.now();
  await assert.rejects(runProcess(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], 500), /timed out/);
  assert.ok(Date.now() - started < 5000);
});

await test('two jobs wanting the same download share one fetch', async () => {
  let fetches = 0;
  const fetchFiles = async () => {
    fetches++;
    await new Promise((r) => setTimeout(r, 100));
    return [{ name: 'a.srt', data: Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nHi\n') }];
  };
  const [a, b] = await Promise.all([cached('test:pack', fetchFiles), cached('test:pack', fetchFiles)]);
  assert.equal(fetches, 1);
  assert.equal(a.files[0].name, 'a.srt');
  assert.equal(b.files[0].data.toString(), a.files[0].data.toString());
  const again = await cached('test:pack', fetchFiles);
  assert.equal(again.hit, true);
  assert.equal(fetches, 1);
  const [dir] = readdirSync(process.env.CACHE_DIR);
  assert.deepEqual(readdirSync(path.join(process.env.CACHE_DIR, dir)).sort(), ['0.bin', 'index.json']);
});

await test('housekeeping removes old downloads, old results and rotates the log', async () => {
  const oldDir = path.join(process.env.CACHE_DIR, 'old-entry');
  mkdirSync(oldDir, { recursive: true });
  writeFileSync(path.join(oldDir, 'index.json'), '{}');
  age(path.join(oldDir, 'index.json'), 40);
  const list = path.join(process.env.CACHE_DIR, 'anime-list-full.json');
  writeFileSync(list, '[]');
  age(list, 40);
  mkdirSync(process.env.RESULTS_DIR, { recursive: true });
  const r = (name, days) => {
    const f = path.join(process.env.RESULTS_DIR, name);
    writeFileSync(f, 'x');
    age(f, days);
    return f;
  };
  const oldSrt = r('aaaa.srt', 70);
  const newSrt = r('bbbb.srt', 5);
  const oldFail = r('cccc.fail.json', 2);
  mkdirSync(process.env.LOGS_DIR, { recursive: true });
  const logFile = path.join(process.env.LOGS_DIR, 'addon.log');
  writeFileSync(logFile, 'x'.repeat(500));

  const done = await housekeeping();
  assert.deepEqual(done, { cache: 1, results: 2, rotated: true });
  assert.equal(existsSync(oldDir), false);
  assert.equal(existsSync(list), true, 'the anime id list is not a cached download');
  assert.equal(readdirSync(process.env.CACHE_DIR).length, 2, 'the fresh download stays');
  assert.equal(existsSync(oldSrt), false);
  assert.equal(existsSync(newSrt), true);
  assert.equal(existsSync(oldFail), false);
  assert.equal(existsSync(`${logFile}.1`), true);
  assert.equal(existsSync(logFile), false);
});

await test('downloads over the size limit are refused, once', async () => {
  const big = Buffer.alloc(2000, 1);
  // announced size too big: refused before reading the body
  hits.length = 0;
  handler = (req, res) => res.end(big);
  await assert.rejects(getBuffer(`${base}/big`, { maxBytes: 1000 }), /HTTP 413.*larger than 1000 bytes/);
  assert.equal(hits.length, 1, 'a refusal is not retried');
  // no announced size (chunked): refused while reading
  hits.length = 0;
  handler = (req, res) => {
    res.writeHead(200);
    res.write(big.subarray(0, 800));
    setTimeout(() => res.end(big.subarray(800)), 20);
  };
  await assert.rejects(getBuffer(`${base}/chunked`, { maxBytes: 1000 }), /HTTP 413/);
  assert.equal(hits.length, 1);
  // under the limit is untouched
  handler = (req, res) => res.end(big);
  assert.equal((await getBuffer(`${base}/ok`, { maxBytes: 5000 })).length, 2000);
  assert.equal((await getBuffer(`${base}/default`)).length, 2000, 'the default limit is far above a subtitle');
});

await test('a subtitle file that is too large is not taken out of an archive', async () => {
  const { default: AdmZip } = await import('adm-zip');
  const { extractArchive } = await import('../src/archive.js');
  const { config } = await import('../src/config.js');
  const z = new AdmZip();
  z.addFile('small.srt', Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nHi\n'));
  z.addFile('huge.srt', Buffer.alloc(6 * 1024 * 1024, 0x61)); // compresses to a few KB
  const zipped = z.toBuffer();
  assert.ok(zipped.length < 100000, 'the archive itself is small');
  assert.equal(config.maxSubtitleBytes, 5 * 1024 * 1024);
  assert.deepEqual((await extractArchive('pack.zip', zipped)).map((f) => f.name), ['small.srt']);
  assert.deepEqual(await extractArchive('plain.srt', Buffer.alloc(6 * 1024 * 1024, 0x61)), [], 'a plain file over the limit too');
});

srv.closeAllConnections?.();
srv.close();

await test('a URL with a broken %-sequence does not take the server down', async () => {
  const port = await new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
  const serverJs = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'server.js');
  // The fresh anime id list written above keeps the server from downloading one.
  const child = spawn(process.execPath, [serverJs], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', ADDON_TOKEN: 't0k', PUBLIC_URL: '' },
    stdio: 'ignore',
  });
  try {
    const url = `http://127.0.0.1:${port}`;
    let up = false;
    for (let i = 0; i < 50 && !up; i++) {
      up = await fetch(`${url}/health`).then((x) => x.ok, () => false);
      if (!up) await new Promise((r) => setTimeout(r, 200));
    }
    assert.ok(up, 'server did not start');
    const bad = await fetch(`${url}/t0k/%E0%A4%A`);
    assert.ok(bad.status >= 400 && bad.status < 500, `status ${bad.status}`);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal((await fetch(`${url}/health`)).status, 200, 'server died after the malformed URL');
    assert.equal((await fetch(`${url}/t0k/manifest.json`)).status, 200);
    assert.equal((await fetch(`${url}/manifest.json`)).status, 404, 'no access without the token');
  } finally {
    child.kill();
  }
});

await test('keys and tokens in a link never reach a message', async () => {
  const { HttpError, redact } = await import('../src/http.js');
  const { message } = new HttpError(429, 'https://sub.example/search?id=tt1&key=SECRET1&format=srt', '');
  assert.equal(message, 'HTTP 429 for https://sub.example/search?id=tt1&key=***&format=srt');
  assert.equal(redact('https://a.example/?api_key=SECRET2&token=SECRET3&monkey=1'), 'https://a.example/?api_key=***&token=***&monkey=1');
});

await test("Wyzie's advert is removed from a GBK file without breaking it", async () => {
  const { withoutAdvert } = await import('../src/providers/wyzie.js');
  const cue = Buffer.concat([Buffer.from('2\r\n00:00:05,000 --> 00:00:06,000\r\n'), Buffer.from([0xc4, 0xe3, 0xba, 0xc3])]); // GBK
  const file = Buffer.concat([Buffer.from("1\r\n00:00:00,000 --> 00:00:04,000\r\nYou're on the free plan\r\n\r\n"), cue]);
  assert.deepEqual(withoutAdvert(file), cue);
  assert.equal(withoutAdvert(cue), cue, 'no advert: untouched');
});

await test('a broken anime list is downloaded again, and an error page never replaces a good one', async () => {
  const file = path.join(process.env.CACHE_DIR, 'anime-list-full.json');
  const good = JSON.stringify([{ kitsu_id: 1, imdb_id: 'tt0000009', type: 'TV', season: { tvdb: 2 } }]);
  const realFetch = globalThis.fetch;
  let page = good;
  globalThis.fetch = async () => new Response(page);
  try {
    writeFileSync(file, '<html>half a pa'); // cut off, with a fresh date
    const first = await import('../src/anime.js?broken');
    assert.deepEqual(await first.resolveAnimeId('kitsu:1:3', () => {}), { imdbId: 'tt0000009', season: 2, episode: 3 });
    assert.equal(readFileSync(file, 'utf8'), good);
    page = '<html>Service unavailable</html>';
    age(file, 30);
    const second = await import('../src/anime.js?page');
    assert.equal((await second.resolveAnimeId('kitsu:1:3', () => {})).imdbId, 'tt0000009');
    assert.equal(readFileSync(file, 'utf8'), good);
  } finally {
    globalThis.fetch = realFetch;
  }
});

await test('a disk that cannot be written to does not take the server down', async () => {
  const { config } = await import('../src/config.js');
  const { app } = await import('../bin/server.js');
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => (new URL(url).hostname === '127.0.0.1' ? realFetch(url, opts) : new Response('', { status: 404 }));
  const server = await new Promise((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const token = config.addonToken ? `/${config.addonToken}` : '';
  const kept = config.resultsDir;
  const blocked = path.join(DATA, 'a-file');
  writeFileSync(blocked, '');
  config.resultsDir = path.join(blocked, 'results'); // below a file: nothing can be written
  try {
    for (const name of ['Chinese-English.zh.srt', 'Chinese-English.wait.zh.srt', 'Chinese-English.large.zh.ass']) {
      const r = await realFetch(`${url}${token}/sub/tt0000001/_/${name}`);
      assert.equal(r.status, 200, name);
      assert.match(await r.text(), /No Chinese subtitles were found/, name);
    }
    assert.equal((await realFetch(`${url}/health`)).status, 200);
  } finally {
    config.resultsDir = kept;
    server.close();
    globalThis.fetch = realFetch;
  }
});

console.log(`\n${passed} passed`);
process.exit(0);
