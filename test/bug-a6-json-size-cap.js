// The download size limit (MAX_DOWNLOAD_BYTES) holds for a site's search
// answer too, not only for subtitle files: a site that sends an endless or huge
// JSON answer must not be read whole into memory.
// Local server only. Run: node test/bug-a6-json-size-cap.js
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-a6-json-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
process.env.MAX_DOWNLOAD_BYTES = '100000';

const { getJson } = await import('../src/http.js');

let body = '';
const srv = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(body);
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
try {
  // A small answer (with a byte-order mark, as some sites send) still reads.
  body = '\ufeff{"data":[1,2]}';
  assert.deepEqual(await getJson(`${base}/small`), { data: [1, 2] });
  // 1 MB answer, ten times the limit.
  body = JSON.stringify({ data: 'x'.repeat(1_000_000) });
  await assert.rejects(getJson(`${base}/huge`), /HTTP 413/, 'a JSON answer over the size limit was read whole');
} finally {
  srv.closeAllConnections();
  srv.close();
}
console.log('ok - a JSON answer over the download size limit is refused');
