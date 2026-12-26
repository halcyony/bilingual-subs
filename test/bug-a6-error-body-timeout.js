// A site that answers 5xx and then never finishes the error page times out,
// and like any timeout it is not tried a second time (the wait would double).
// Before the fix the stalled error page was swallowed as an empty body, the
// answer counted as a plain 5xx and the GET was sent again: twice the wait.
// Local server only. Run: node test/bug-a6-error-body-timeout.js
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-a6-errbody-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');

const { getBuffer } = await import('../src/http.js');

let hits = 0;
const srv = http.createServer((req, res) => {
  hits++;
  res.writeHead(503, { 'content-type': 'text/html' });
  res.write('<html>busy'); // never finished
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const started = Date.now();
try {
  await assert.rejects(getBuffer(`${base}/sub.zip`, { timeoutMs: 600 }), /timed out/);
  assert.equal(hits, 1, 'a timed-out request was sent again');
  assert.ok(Date.now() - started < 1100, `took ${Date.now() - started} ms`);
} finally {
  srv.closeAllConnections();
  srv.close();
}
console.log('ok - a 5xx whose error page stalls times out once');
