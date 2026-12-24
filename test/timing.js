// Timing faults found by bin/timing-report.js, one quick case each, on made-up
// cue times. Needs alass, like selftest's timing verdicts. Run: npm test
import assert from 'node:assert/strict';
import { align } from '../src/align.js';
import { makeCase, makeUnrelated, measure, accepted } from '../bin/timing-report.js';

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};

await test('a file with a recap the video lacks is not taken for another cut', async () => {
  const { ref, file, truth } = makeCase('extra opening in file', 5, null);
  const r = await align(ref, file);
  assert.equal(r.method, 'alass');
  assert.ok(accepted(r.timing), JSON.stringify(r.timing));
  assert.ok(measure(r, truth).within1 > 0.98);
  // and the recap's lines are not left in a pile at 0:00
  assert.ok(r.cues.filter((c) => c.start <= 0).length < 2);
  assert.ok(truth.every((t, i) => t === null || r.cues.some((c) => c.text === `line ${i}`)), 'no line of the video is lost');
});

await test('ad breaks are not mistaken for another framerate', async () => {
  const { ref, file, truth } = makeCase('2-6 ad breaks cut from file', 30, null);
  const r = await align(ref, file);
  const m = measure(r, truth);
  assert.ok(m.within1 > 0.95, `${m.within1} within 1 s`);
  assert.equal(r.timing.kind, 'drift');
  assert.ok(r.timing.fixed);
});

await test('another title is still not accepted', async () => {
  for (const useAlass of [true, false]) {
    // Seeds the verdict rejected before these fixes; it does not reject every
    // pair (see lead/reports/timing-2026-12-25.md).
    for (const seed of [0, 2, 3]) {
      const { ref, file } = makeUnrelated(seed, null);
      const { timing } = await align(ref, file, { useAlass });
      assert.ok(!accepted(timing), `seed ${seed}, alass ${useAlass}: ${JSON.stringify(timing)}`);
    }
  }
});

console.log(`${passed} passed`);
