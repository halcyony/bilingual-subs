// Importing a show again keeps a saved episode when the new one is clearly
// shorter (under 80% of its lines); --force replaces it. Temp folders only.
// Run: node test/v023-import-shorter.js
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-v023-import-'));
const TRACKS = path.join(DATA, 'tracks');
const env = { ...process.env, DATA_DIR: DATA, TRACKS_DIR: TRACKS, LOGS_DIR: path.join(DATA, 'logs') };
const tool = fileURLToPath(new URL('../bin/import-tracks.js', import.meta.url));

let imports = 0;
const run = (episodes, ...flags) => {
  const file = path.join(DATA, `import-${++imports}.json.gz`);
  writeFileSync(file, gzipSync(JSON.stringify({ version: 1, shows: { 'huayu-s': { name: 'Mock', episodes } } })));
  const r = spawnSync(process.execPath, [tool, file, ...flags], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};
const episode = (n, word) => ({ video: 'v', lang: 'zh', cues: Array.from({ length: n }, (_, i) => [i * 2000, 1000, `${word} ${i}`]) });
const saved = () => JSON.parse(gunzipSync(readFileSync(path.join(TRACKS, 'huayu-s.json.gz'))).toString('utf8')).episodes;
const size = (key) => [saved()[key].cues.length, saved()[key].cues[0][2]];

run({ '1:1': episode(100, 'old'), '1:2': episode(100, 'old') });
const again = { '1:1': episode(79, 'short'), '1:2': episode(80, 'new') };

const dry = run(again, '--dry');
assert.match(dry, /Would import 1 show\(s\), 1 episode\(s\), 80 cues/);
assert.match(dry, /huayu-s 1:1: 79 lines, 100 saved; kept the saved one/);
assert.deepEqual(size('1:2'), [100, 'old 0']);

const out = run(again);
assert.match(out, /Imported 1 show\(s\), 1 episode\(s\), 80 cues/);
assert.match(out, /huayu-s 1:1: 79 lines, 100 saved; kept the saved one/);
assert.deepEqual(size('1:1'), [100, 'old 0']);
assert.deepEqual(size('1:2'), [80, 'new 0'], 'exactly 80% replaces');

run({ '1:1': episode(120, 'longer') });
assert.deepEqual(size('1:1'), [120, 'longer 0']);

const forced = run({ '1:1': episode(5, 'forced') }, '--force');
assert.doesNotMatch(forced, /kept the saved one/);
assert.deepEqual(size('1:1'), [5, 'forced 0']);
console.log('ok - a clearly shorter episode does not replace a saved one without --force');
