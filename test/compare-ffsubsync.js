import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { compareFfsubsync } from '../bin/compare-ffsubsync.js';
import { toSrt } from '../src/subtitle.js';

const dir = await mkdtemp(path.join(tmpdir(), 'ffsubsync test '));
try {
  const media = path.join(dir, 'clip.wav');
  const original = path.join(dir, 'input.srt');
  const alass = path.join(dir, 'alass.srt');
  const fake = path.join(dir, 'fake.mjs');
  const workingFile = path.join(dir, 'child-cwd.txt');
  const captions = [1000, 5000, 9000].map((start, i) => ({ start, end: start + 1000, text: `Cue ${i}` }));
  const shifted = (ms) => captions.map((cue) => ({ ...cue, start: cue.start + ms, end: cue.end + ms }));
  const inputText = toSrt(captions);
  await writeFile(media, '');
  await writeFile(original, inputText);
  await writeFile(alass, toSrt(shifted(100)));
  await writeFile(fake, `
    import assert from 'node:assert/strict';
    import { writeFileSync } from 'node:fs';
    import path from 'node:path';
    const [reference, inputFlag, input, outputFlag, output] = process.argv.slice(2);
    assert.equal(reference, ${JSON.stringify(media)});
    assert.equal(input, ${JSON.stringify(original)});
    assert.deepEqual([inputFlag, outputFlag], ['-i', '-o']);
    assert.equal(path.dirname(output), process.cwd());
    assert.equal(process.env.FFSUBSYNC_TEST_SECRET, undefined);
    writeFileSync(${JSON.stringify(workingFile)}, process.cwd());
    writeFileSync(output, ${JSON.stringify(toSrt(shifted(700)))});
  `);
  process.env.FFSUBSYNC_TEST_SECRET = 'fixture sentinel';
  const options = { media, original, alass, executable: process.execPath, prefix: [fake] };
  const report = await compareFfsubsync(options);
  assert.equal(report.status, 'complete');
  assert.deepEqual(report.ffsubsyncFromOriginal.windows.map((w) => w.medianStartDeltaMs), [700, 700, 700]);
  assert.deepEqual(report.alassFromOriginal.windows.map((w) => w.medianStartDeltaMs), [100, 100, 100]);
  assert.deepEqual(report.ffsubsyncMinusAlass.windows.map((w) => w.medianStartDeltaMs), [600, 600, 600]);
  assert.equal(await readFile(original, 'utf8'), inputText);
  await assert.rejects(readFile(path.join(await readFile(workingFile, 'utf8'), 'aligned.srt')), { code: 'ENOENT' });
  await writeFile(alass, toSrt(shifted(100).slice(0, 2)));
  const mismatch = await compareFfsubsync(options);
  assert.equal(mismatch.ffsubsyncMinusAlass.status, 'not-comparable');
  const skipped = await compareFfsubsync({ ...options, executable: path.join(dir, 'missing-exe') });
  assert.deepEqual(skipped, { status: 'skipped', reason: 'ffsubsync executable unavailable.' });
  await assert.rejects(compareFfsubsync({ ...options, media: 'https://example.invalid/clip.mp4' }), /Expected a local file/);
  console.log('Local ffsubsync invocation, metrics, mismatch, cleanup, missing executable and URL rejection passed.');
} finally {
  delete process.env.FFSUBSYNC_TEST_SECRET;
  await rm(dir, { recursive: true, force: true });
}
