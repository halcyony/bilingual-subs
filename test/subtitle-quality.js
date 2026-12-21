import { appendFileSync, writeFileSync } from 'node:fs';
import { devNull } from 'node:os';
import { pathToFileURL } from 'node:url';

const cases = [
  { id: 'wrong-episode', check: 'Release title redirects the request from episode 5 to episode 6.' },
  { id: 'timing-offset', check: 'A 2.5 s Chinese offset is corrected against the English subtitle.' },
  { id: 'missing-chinese', check: 'A persistently malformed translation leaves 60 cues without Chinese and preserves adjacent cues.' },
];
const results = new Map();

export async function qualityCase(id, run) {
  try {
    await run();
    results.set(id, 'pass');
  } catch (error) {
    results.set(id, 'fail');
    throw error;
  }
}

async function report(outputPath) {
  process.env.DOTENV_CONFIG_PATH = devNull;
  // Exercise the built-in aligner even on hosts with an optional alass install.
  process.env.ALASS_PATH = devNull;
  process.env.PATH = '';

  let suite = 'pass';
  try {
    await import('./pipeline.mock.js');
  } catch (error) {
    console.error(error);
    suite = 'fail';
  }
  const rows = cases.map((test) => ({ ...test, status: results.get(test.id) ?? 'not run' }));
  if (rows.some(({ status }) => status !== 'pass')) suite = 'fail';
  if (suite === 'fail') process.exitCode = 1;

  const summary = [
    '## Offline subtitle quality',
    '',
    `Mock pipeline suite: **${suite.toUpperCase()}**`,
    '',
    '| Case | Check | Result |',
    '| --- | --- | --- |',
    ...rows.map(({ id, check, status }) => `| ${id} | ${check} | ${status.toUpperCase()} |`),
    '',
    'Synthetic subtitles and mocked providers. Timing compares two subtitle tracks. Actual playback and translation quality are outside this check.',
    '',
  ].join('\n');
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  if (outputPath) writeFileSync(outputPath, `${JSON.stringify({ suite, cases: rows }, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  report(process.argv[2]).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
