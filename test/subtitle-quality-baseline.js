import assert from 'node:assert/strict';
import { devNull } from 'node:os';
import { summarizeCueStarts } from '../bin/compare-ffsubsync.js';
import { pickEpisodeFiles } from '../src/episode.js';
import { mergeBilingual } from '../src/merge.js';
import { releaseMatch } from '../src/release.js';

process.env.DOTENV_CONFIG_PATH = devNull;
const { align } = await import('../src/align.js');
const cue = (start, end, text) => ({ start, end, text });

const pack = ['Example.S01E05.srt', 'Example.S01E06.srt'].map((name) => ({ name }));
const selected = pickEpisodeFiles(pack, 1, 6);
const unknownKept = pickEpisodeFiles([{ name: 'Example.srt' }], 1, 6).length;
assert.deepEqual(selected, [pack[1]]);
assert.equal(unknownKept, 1);
const release = 'Example.2020.Extended.1080p.BluRay-GROUP';
const sameEdition = releaseMatch(release, [release]);
const otherEdition = releaseMatch(release, ['Example.2020.Theatrical.1080p.BluRay-GROUP']);
assert.ok(otherEdition.why.includes('edition mismatch'));
assert.ok(sameEdition.score > otherEdition.score);

const wrongPack = [{ name: 'Example.S01E04.srt' }, { name: 'Example.S01E05.srt' }];
const allWrong = pickEpisodeFiles(wrongPack, 1, 6);
assert.deepEqual(allWrong, []);
// Whether the unnumbered file should survive here is not settled: recorded only.
const mixedPack = [{ name: 'Example.srt' }, { name: 'Example.S01E05.srt' }];
const mixed = pickEpisodeFiles(mixedPack, 1, 6);
assert.ok(!mixed.includes(mixedPack[1]));

const untagged = 'Example.2020.1080p.BluRay-GROUP';
const missingEdition = {
  videoOnlyUntagged: releaseMatch(untagged, [release]),
  subtitleOnlyUntagged: releaseMatch(release, [untagged]),
  bothUntagged: releaseMatch(untagged, [untagged]),
};
for (const [id, { why }] of Object.entries(missingEdition)) {
  assert.ok(!why.some((reason) => reason.startsWith('edition=')), id);
}
assert.ok(!missingEdition.bothUntagged.why.includes('edition mismatch'));

let nextStart = 5000;
const reference = Array.from({ length: 180 }, (_, i) => {
  const duration = 1200 + (i * 7919 % 2500);
  const result = cue(nextStart, nextStart + duration, `Synthetic cue ${i}`);
  nextStart += duration + 300 + (i * 104729 % 4000);
  return result;
});
const timing = [];
for (const [id, offset] of Object.entries({
  unchanged: () => 0,
  'constant-offset': () => 2500,
  'large-offset': () => 52000,
  'gradual-drift': (i) => 1000 + i * 30,
  'cut-step': (i) => i < 90 ? 0 : 6000,
})) {
  const input = reference.map(({ start, end, text }, i) => cue(start + offset(i), end + offset(i), text));
  const result = await align(reference, input, { useAlass: false });
  const before = summarizeCueStarts(reference, input).windows.map((window) => window.medianStartDeltaMs);
  const after = summarizeCueStarts(reference, result.cues).windows.map((window) => window.medianStartDeltaMs);
  timing.push({ id, method: result.method, kind: result.timing.kind, fixed: result.timing.fixed, beforeMs: before, afterMs: after });
  if (id === 'gradual-drift' || id === 'cut-step') {
    assert.equal(result.timing.fixed, false, id);
    assert.equal(result.timing.kind, 'drift', id);
  } else {
    assert.equal(result.timing.fixed, true, id);
    assert.ok(after.every((ms) => Math.abs(ms) <= 150), id);
  }
}

// Keep the input on the full timeline and remove 17 cues from the reference.
// The missing dialogue creates a weak distant overlap despite a correct shift.
const fullTimeline = reference.map(({ start, end, text }) => cue(start + 30000, end + 30000, text));
const gappedReference = fullTimeline.filter((_, i) => i < 22 || i >= 39);
for (const shift of [52000, -30000]) {
  const id = `reference-gap-offset-${shift}ms`;
  const input = fullTimeline.map(({ start, end, text }) => cue(start + shift, end + shift, text));
  const result = await align(gappedReference, input, { useAlass: false });
  assert.equal(result.medianShiftMs, -shift, id);
  assert.ok(result.cues.every(({ start }, i) => Math.abs(start - fullTimeline[i].start) <= 150), id);
  assert.equal(result.timing.fixed, true, id);
  assert.equal(result.timing.kind, 'offset', id);
  timing.push({ id, method: result.method, kind: result.timing.kind, fixed: result.timing.fixed, correctionMs: result.medianShiftMs });
}

// Correct for one large offset, but the last 30 cues are displaced again.
const displacedEnding = [];
for (const [id, stretch] of [['displaced-ending', 1], ['displaced-ending-longer-cues', 1.25]]) {
  const input = reference.map(({ start, end, text }, i) => {
    const shift = i < 150 ? 52000 : 152000;
    const duration = Math.round((end - start) * (i < 150 ? 1 : stretch));
    return cue(start + shift, start + shift + duration, text);
  });
  const result = await align(reference, input, { useAlass: false });
  const before = summarizeCueStarts(reference, input).windows.map((window) => window.medianStartDeltaMs);
  const after = summarizeCueStarts(reference, result.cues).windows.map((window) => window.medianStartDeltaMs);
  displacedEnding.push({ id, method: result.method, kind: result.timing.kind, fixed: result.timing.fixed, beforeMs: before, afterMs: after, chunkShiftsMs: result.timing.chunkShiftsMs });
  assert.equal(result.timing.fixed, false, id);
  // fixed stays false even with only the local search, so also require the
  // constructed -100 s residual, which only the wide check can find.
  assert.ok(Math.abs(result.timing.chunkShiftsMs.at(-1) + 100000) <= 150, id);
}

// An English-only interjection beside matched pairs, then one known missing
// translation. Only the interjection is labelled as intentional.
const interjection = 'Hmm.';
const controlEnglish = [
  cue(0, 1500, 'First matched line.'), cue(1600, 2400, interjection),
  cue(2500, 4000, 'Second matched line.'), cue(5000, 6500, 'Untranslated line.'),
];
const controlChinese = [cue(0, 1500, '\u4f60\u597d'), cue(2500, 4000, '\u7b49\u7b49')];
const controlOutput = mergeBilingual(controlChinese, controlEnglish);
assert.deepEqual(controlOutput, [
  cue(0, 1500, '\u4f60\u597d\nFirst matched line.'), cue(1600, 2400, interjection),
  cue(2500, 4000, '\u7b49\u7b49\nSecond matched line.'), cue(5000, 6500, 'Untranslated line.'),
]);
const englishOnly = controlOutput.filter(({ text }) => !/\p{Script=Han}/u.test(text));
const missingChinese = {
  intentionalEnglishOnly: englishOnly.filter(({ text }) => text === interjection).length,
  unexpectedMissingChinese: englishOnly.filter(({ text }) => text !== interjection).length,
};
assert.deepEqual(missingChinese, { intentionalEnglishOnly: 1, unexpectedMissingChinese: 1 });

const english = [
  cue(0, 1500, 'Hello.'), cue(3000, 4500, 'Oh.'),
  cue(6000, 7500, 'The next clue is missing.'),
  cue(10000, 18500, 'A deliberately long line for the diagnostic count.'),
  cue(18000, 19500, 'The last line.'),
];
const chinese = [cue(0, 1500, '\u4f60\u597d')];
const output = mergeBilingual(chinese, english);
assert.equal(output[0].text, '\u4f60\u597d\nHello.');
assert.ok(output.some(({ text }) => text === 'Oh.'));
const counts = (cues) => ({
  cueCount: cues.length,
  intentionalEnglishOnly: cues.filter(({ text }) => text === 'Oh.').length,
  knownMissingChinese: cues.filter(({ text }) => text === 'The next clue is missing.').length,
  overlaps: cues.reduce((count, a, i) => count + cues.slice(i + 1).filter((b) => a.start < b.end && b.start < a.end).length, 0),
  over7Seconds: cues.filter(({ start, end }) => end - start > 7000).length,
  linesOver42Characters: cues.flatMap(({ text }) => text.split('\n')).filter((line) => [...line].length > 42).length,
});
console.log(JSON.stringify({
  episodePack: { selected: selected.length, rejectedKnownMismatch: pack.length - selected.length, unknownKept },
  editionMismatch: { control: sameEdition.score, conflict: otherEdition.score, reasons: otherEdition.why },
  episodePackNegatives: { allWrong: allWrong.map(({ name }) => name), unnumberedPlusWrong: mixed.map(({ name }) => name) },
  missingEdition: Object.fromEntries(Object.entries(missingEdition).map(([id, { score, why }]) => [id, { score, reasons: why }])),
  timing,
  displacedEnding,
  coverageControl: { englishInput: counts(english), mergedOutput: counts(output) },
  missingChinese,
}, null, 2));
