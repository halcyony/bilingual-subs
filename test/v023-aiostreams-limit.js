// An AIOStreams answer over the size limit is stopped while it is read, and
// the limit is in bytes. Local server only. Run: node test/v023-aiostreams-limit.js
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-v023-aio-'));
process.env.DATA_DIR = DATA;
process.env.LOGS_DIR = path.join(DATA, 'logs');

let handler;
const srv = http.createServer((req, res) => handler(res));
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
process.env.AIOSTREAMS_URL = `http://127.0.0.1:${srv.address().port}/x/manifest.json`;
const { listStreams } = await import('../src/aiostreams.js');
const video = { imdbId: 'tt0000001', season: null, episode: null };

try {
  // 9 million bytes sent, then the answer stays open.
  handler = (res) => {
    res.writeHead(200);
    res.write(Buffer.alloc(9_000_000, 0x20));
  };
  const started = Date.now();
  assert.deepEqual(await listStreams(video, 4000), { error: 'answer too large' });
  assert.ok(Date.now() - started < 3000, 'stopped without waiting for the end');
  console.log('ok - an oversized answer is stopped while it is read');

  // 3 million characters, 9 million bytes.
  handler = (res) => res.end(JSON.stringify({ streams: [], note: '好'.repeat(3_000_000) }));
  assert.deepEqual(await listStreams(video, 4000), { error: 'answer too large' });
  console.log('ok - the limit counts bytes');

  handler = (res) => res.end(`﻿${JSON.stringify({ streams: [{ name: '好' }] })}`);
  assert.deepEqual(await listStreams(video, 4000), { streams: [{ name: '好' }] });
  console.log('ok - a normal answer is read');
} finally {
  srv.closeAllConnections();
  srv.close();
}
