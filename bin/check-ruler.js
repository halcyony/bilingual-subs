#!/usr/bin/env node
// Lead's check on real titles: does src/ruler.js find the times inside the
// copies played last? Run it where the server runs:
//   node bin/check-ruler.js [how many, 8]
// Prints file names, counts and times only, never an address. No downloads from
// subtitle sites and no translation; a few small reads per title.
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { config } from '../src/config.js';
import { isYouTube } from '../src/episode.js';
import { findRuler } from '../src/ruler.js';
import { loadSettings } from '../src/settings.js';

loadSettings(() => {}); // the AIOStreams link is kept there
if (!config.aiostreamsUrl) {
  console.log('no AIOStreams link is set, so there is nothing to check');
  process.exit(1);
}

const watch = JSON.parse(await readFile(path.join(config.logsDir, 'watch.json'), 'utf8'));
// What the ruler remembers goes to a folder of its own, not to the real one.
config.logsDir = await mkdtemp(path.join(os.tmpdir(), 'check-ruler-'));
const items = Object.values(watch.items || {})
  .filter((i) => i?.video && !isYouTube(i.video))
  .sort((a, b) => b.playedAt - a.playedAt)
  .slice(0, Number(process.argv[2]) || 8);
for (const { video, filename, videoSize } of items) {
  const started = Date.now();
  const lines = [];
  const log = (s) => lines.push(String(s).replace(/https?:\S+/g, '[address]').replace(/^ruler: /, '').slice(0, 140));
  const r = await findRuler(video, { filename, videoSize, budgetMs: 25_000, log });
  const what = r ? `${r.source}, ${r.fps} fps, ${r.tracks.length} tracks` : 'none';
  console.log(`${video.imdbId} ${((Date.now() - started) / 1000).toFixed(1)} s ${what} | ${lines.join(' / ')}`);
  await new Promise((resolve) => setTimeout(resolve, 3000));
}
process.exit(0);
