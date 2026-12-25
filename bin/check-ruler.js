#!/usr/bin/env node
// Lead's check on real titles: does src/ruler.js find the times inside the
// copies played last, and how does the saved subtitle of each play measure
// against them? Run it where the server runs:
//   node bin/check-ruler.js [how many, 8] [--cross]
// --cross also measures each saved subtitle against the rulers of the other
// titles and prints the largest share found (what another title's file reaches).
// Prints file names, counts and times only, never an address. No downloads from
// subtitle sites and no translation; a few small reads per title.
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { config } from '../src/config.js';
import { isYouTube, videoKey, videoLabel } from '../src/episode.js';
import { jobKey } from '../src/jobs.js';
import { measure, rulerCues } from '../src/measure.js';
import { findRuler } from '../src/ruler.js';
import { loadSettings } from '../src/settings.js';
import { parse } from '../src/subtitle.js';

loadSettings(() => {}); // the AIOStreams link is kept there
if (!config.aiostreamsUrl) {
  console.log('no AIOStreams link is set, so there is nothing to check');
  process.exit(1);
}

const watch = JSON.parse(await readFile(path.join(config.logsDir, 'watch.json'), 'utf8'));
// What the ruler remembers goes to a folder of its own, not to the real one.
config.logsDir = await mkdtemp(path.join(os.tmpdir(), 'check-ruler-'));
const args = process.argv.slice(2);
const cross = args.includes('--cross');
const items = Object.values(watch.items || {})
  .filter((i) => i?.video && !isYouTube(i.video))
  .sort((a, b) => b.playedAt - a.playedAt)
  .slice(0, Number(args.find((a) => !a.startsWith('--'))) || 8);
// What --cross compares: one entry per play that has a ruler or a saved file.
const found = [];
const savedCues = async (video, filename) => {
  const srt = await readFile(path.join(config.resultsDir, `${jobKey(video, filename)}.srt`), 'utf8').catch(() => null);
  return srt === null ? null : parse(srt);
};
// The measurement of the saved subtitle, as one piece of the title's line.
async function measured(ruler, cues) {
  if (!cues) return 'no saved subtitle';
  if (!ruler) return 'saved subtitle not measured';
  try {
    const started = Date.now();
    const m = await measure(ruler, cues);
    const took = Date.now() - started;
    const offs = m.points.map((p) => (p.offMs === null ? '-' : p.offMs)).join(' ');
    return `ok ${m.ok}, share ${m.share.toFixed(2)}, speed ${m.speed.toFixed(5)}, off ${offs} ms, measured in ${took} ms`;
  } catch (e) {
    return `not measured (${e.name})`;
  }
}
for (const { video, filename, videoSize } of items) {
  const started = Date.now();
  const lines = [];
  const log = (s) => lines.push(String(s).replace(/https?:\S+/g, '[address]').replace(/^ruler: /, '').slice(0, 140));
  const r = await findRuler(video, { filename, videoSize, budgetMs: 25_000, log });
  const what = r ? `${r.source}, ${r.fps} fps, ${r.tracks.length} tracks` : 'none';
  console.log(`${video.imdbId} ${((Date.now() - started) / 1000).toFixed(1)} s ${what} | ${lines.join(' / ')}`);
  const ruler = r ? rulerCues(r.track) : null;
  const cues = await savedCues(video, filename);
  console.log(`  ${videoLabel(video)} ${filename || '(no file name)'}: ${await measured(ruler, cues)}`);
  found.push({ key: videoKey(video), label: videoLabel(video), filename, ruler, cues });
  await new Promise((resolve) => setTimeout(resolve, 3000));
}
if (cross) {
  console.log('largest share against the rulers of other titles:');
  for (const one of found) {
    if (!one.cues) continue;
    const others = found.filter((o) => o.ruler && o.key !== one.key);
    let most = null;
    for (const o of others) {
      try {
        most = Math.max(most ?? 0, (await measure(o.ruler, one.cues)).share);
      } catch {}
    }
    console.log(`  ${one.label} ${one.filename || '(no file name)'}: ${most === null ? 'no other ruler' : `${most.toFixed(2)} of ${others.length} rulers`}`);
  }
}
process.exit(0);
