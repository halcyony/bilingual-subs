// A download refused for its announced size (Content-Length over the limit)
// must let go of the connection at once. Before the fix the body was never read
// nor cancelled: the socket stayed open, with the site still sending, until the
// garbage collector came by. Local server only. Run: node test/bug-a6-refused-download-socket.js
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-a6-sock-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');

const { getBuffer } = await import('../src/http.js');

let closed;
const srv = http.createServer((req, res) => {
  closed = new Promise((r) => res.on('close', () => r('closed')));
  const big = Buffer.alloc(40 * 1024 * 1024, 0x61);
  res.writeHead(200, { 'content-length': big.length, 'content-type': 'application/octet-stream' });
  res.end(big);
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;

await assert.rejects(getBuffer(`${base}/big.zip`, { maxBytes: 1000, timeoutMs: 60000 }), /HTTP 413/);
const outcome = await Promise.race([closed, new Promise((r) => setTimeout(() => r('still open'), 2000))]);
srv.closeAllConnections();
srv.close();
assert.equal(outcome, 'closed', 'the refused download still holds its connection');
console.log('ok - a download refused for its announced size lets go of the connection');
