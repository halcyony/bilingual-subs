// A server clock that was once set ahead leaves a date in the future in
// logs/report-state and logs/stats.json. After the clock is put right, the
// weekly problem report and the daily stats lines must still come, not stay
// away until the clock catches up with that date.
// Run: node test/bug-a4-future-report.js
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-bug-a4-report-'));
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
const stats = await import('../src/stats.js');

mkdirSync(config.logsDir, { recursive: true });
const DAY = 24 * 3600 * 1000;
const NOW = new Date(2026, 11, 25, 12).getTime();
const FUTURE = NOW + 365 * DAY;

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};

await test('the weekly report comes again after the clock was set back', async () => {
  writeFileSync(path.join(config.logsDir, 'report-state.json'), JSON.stringify({ since: FUTURE }));
  const written = await report.reportTick(() => {}, NOW);
  assert.notEqual(written, null, 'no weekly report for a year');
});

await test('the daily stats lines come again after the clock was set back', async () => {
  writeFileSync(path.join(config.logsDir, 'stats.json'), JSON.stringify({ since: FUTURE, counts: {} }));
  const lines = await stats.statsTick(() => {}, NOW);
  assert.ok(lines.length > 0, 'no stats lines for a year');
});

console.log(`${passed} passed`);
