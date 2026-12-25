// Runs the tests one after another, one line per file, and stops at the first
// that fails, with its output and exit code. New test files are found by
// themselves. Run: npm test
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// These run first, in this order; any other follows by name.
const FIRST = ['selftest', 'pipeline.mock', 'robustness', 'addon', 'opensubtitles', 'spend', 'translate-en', 'ass', 'fill', 'next', 'names', 'clean', 'learn', 'watch', 'pages', 'restart'].map((n) => `${n}.js`);
// Not tests: this file, mocks, baselines and comparison tools.
const NOT_TESTS = new Set(['all.js', 'mock-subs.js', 'restart-mock.js', 'subtitle-quality.js', 'subtitle-quality-baseline.js', 'compare-ffsubsync.js', 'make-mkv.js']);

const dir = new URL('./', import.meta.url);
const found = readdirSync(dir).filter((f) => f.endsWith('.js') && !NOT_TESTS.has(f)).sort();
const files = [...FIRST.filter((f) => found.includes(f)), ...found.filter((f) => !FIRST.includes(f))];

// Resolves with the exit code (1 when stopped by a signal) and everything printed.
const run = (file) => new Promise((resolve) => {
  const child = spawn(process.execPath, [fileURLToPath(new URL(file, dir))], { stdio: ['ignore', 'pipe', 'pipe'] });
  const output = [];
  child.stdout.on('data', (d) => output.push(d));
  child.stderr.on('data', (d) => output.push(d));
  child.on('error', (e) => resolve({ code: 1, output: String(e) }));
  child.on('close', (code, signal) => resolve({ code: code ?? 1, signal, output: Buffer.concat(output) }));
});

for (const file of files) {
  const started = Date.now();
  const { code, signal, output } = await run(file);
  const took = `${((Date.now() - started) / 1000).toFixed(1)}s`;
  if (code) {
    process.stdout.write(output);
    console.log(`FAIL test/${file} (${signal ?? `exit ${code}`}, ${took})`);
    process.exitCode = code;
    break;
  }
  console.log(`ok   test/${file} (${took})`);
}
