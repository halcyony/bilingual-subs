// Housekeeping drops old job records by rewriting logs/jobs.jsonl. A job that
// finishes while that rewrite runs must not lose its record (the daily search
// for better subtitles and the weekly report read those records).
// Run: node test/bug-a4-prune-race.js
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-bug-a4-prune-'));
process.env.DATA_DIR = DATA;
process.env.CACHE_DIR = path.join(DATA, 'cache');
process.env.RESULTS_DIR = path.join(DATA, 'results');
process.env.LOGS_DIR = path.join(DATA, 'logs');
process.env.PREFETCH_NEXT_EPISODE = 'false';
process.env.TRANSLATE_MONTHLY_LIMIT_USD = '';
process.env.ZHSUB_URL = '';
process.env.NOTIFY_URL = '';
for (const k of ['OPENSUBTITLES_API_KEY', 'SUBDL_API_KEY', 'ASSRT_TOKEN', 'DEEPL_API_KEY', 'ANTHROPIC_API_KEY', 'WYZIE_API_KEY', 'SUBSOURCE_API_KEY', 'AIOSTREAMS_URL']) process.env[k] = '';

const { config } = await import('../src/config.js');
const report = await import('../src/report.js');

mkdirSync(config.logsDir, { recursive: true });
const DAY = 24 * 3600 * 1000;
const NOW = Date.now();
const file = path.join(config.logsDir, 'jobs.jsonl');

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};

await test('a record written while old records are dropped is kept', async () => {
  // Many old and recent records, so that the rewrite takes a moment.
  const old = Array.from({ length: 3000 }, (_, i) => JSON.stringify({ at: NOW - 100 * DAY, imdbId: `tt${i}`, outcome: 'merged' }));
  const recent = Array.from({ length: 3000 }, (_, i) => JSON.stringify({ at: NOW - DAY, imdbId: `tt9${i}`, outcome: 'merged' }));
  writeFileSync(file, `${[...old, ...recent].join('\n')}\n`);
  const video = { imdbId: 'tt7654321', season: null, episode: null };
  const result = { mode: 'merged', trouble: [], chosen: null, reference: null, candidates: [] };
  const writes = [];
  const pruning = report.pruneRecords(NOW);
  // Jobs finishing during the rewrite, a few event-loop turns apart.
  for (let i = 0; i < 5; i++) {
    writes.push(report.recordJob(video, `During.${i}.mkv`, { result }, NOW));
    await new Promise((r) => setImmediate(r));
  }
  await Promise.all([pruning, ...writes]);
  const files = (await report.readRecords()).filter((r) => r.imdbId === 'tt7654321').map((r) => r.file);
  assert.equal(files.length, 5, `records lost during the rewrite: kept ${JSON.stringify(files)}`);
});

console.log(`${passed} passed`);
