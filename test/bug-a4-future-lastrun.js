// A server clock that was once set ahead leaves a lastRun in the future in
// logs/sync.json and logs/watch.json. After the clock is put right, the weekly
// timing check and the daily search for better subtitles must still run, not
// stay silent until the clock catches up with that date.
// Run: node test/bug-a4-future-lastrun.js
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-bug-a4-clock-'));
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
const { runRecheck, readSync } = await import('../src/recheck.js');
const { watchTick } = await import('../src/watch.js');

mkdirSync(config.logsDir, { recursive: true });
mkdirSync(config.resultsDir, { recursive: true });
const DAY = 24 * 3600 * 1000;
const NOW = new Date(2026, 11, 25, 12).getTime();
const FUTURE = NOW + 365 * DAY; // written while the clock was a year ahead

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};

await test('weekly check runs again after the clock was set back', async () => {
  writeFileSync(path.join(config.logsDir, 'sync.json'), JSON.stringify({ lastRun: FUTURE, results: [] }));
  const r = await runRecheck({ findRuler: async () => null, measure: async () => ({}), now: () => NOW, idle: async () => {}, sleep: async () => {} });
  assert.notEqual(r, null, 'the weekly check stays silent for a year');
  assert.equal((await readSync()).lastRun, NOW);
});

await test('daily search for better subtitles runs again after the clock was set back', async () => {
  writeFileSync(path.join(config.logsDir, 'watch.json'), JSON.stringify({ lastRun: FUTURE, items: {} }));
  const r = await watchTick(() => {}, NOW);
  assert.notEqual(r, null, 'the daily search stays silent for a year');
});

console.log(`${passed} passed`);
