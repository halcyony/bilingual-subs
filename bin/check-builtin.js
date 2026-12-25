#!/usr/bin/env node
// Lead's check on a real title: can the text subtitle built into a copy played
// lately be read? Run it where the server runs:
//   node bin/check-builtin.js <imdb id>
// Prints counts and times only: no address and no line of the subtitle. Stops at
// the first refused request, so that playback is not disturbed.
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readText, usable } from '../src/builtin.js';
import { config } from '../src/config.js';
import { findRuler, readerFor } from '../src/ruler.js';
import { loadSettings } from '../src/settings.js';

loadSettings(() => {});
const watch = JSON.parse(await readFile(path.join(config.logsDir, 'watch.json'), 'utf8'));
config.logsDir = await mkdtemp(path.join(os.tmpdir(), 'check-builtin-'));
const items = Object.values(watch.items || {}).filter((i) => i?.video?.imdbId === process.argv[2] && i.filename);
for (const { video, filename, videoSize } of items) {
  const r = await findRuler(video, { filename, videoSize, budgetMs: 30_000 });
  const tracks = (r?.tracks || []).filter((t) => t.kind === 'text' && t.events.length && (t.lang === 'en' || t.lang === 'zh'));
  console.log(`${filename.slice(0, 70)}: ${r ? `${r.source}, ${tracks.length} text tracks in English or Chinese` : 'no ruler'}`);
  if (!r?.copy || !tracks.length) continue;
  const track = tracks[0];
  const stop = new AbortController();
  const read = readerFor(r);
  const seen = { requests: 0, bytes: 0, refused: 0 };
  const started = Date.now();
  const counted = async (offset, length) => {
    seen.requests++;
    try {
      const buf = await read(offset, length);
      seen.bytes += buf.length;
      return buf;
    } catch (e) {
      if (e.status) {
        seen.refused++;
        console.log(`refused with ${e.status} after ${seen.requests} requests, stopping`);
        stop.abort();
      }
      throw e;
    }
  };
  const got = await readText(counted, track, { signal: stop.signal, log: (s) => console.log(s) });
  const lengths = got.cues.map((c) => c.text.length);
  console.log(`${track.lang} ${track.codec}, relPos ${track.events[0].relPos === null ? 'missing' : 'there'}: ${got.cues.length} cues of ${track.events.length} events, ${got.missing} missing, complete ${got.complete}, usable ${usable(got, track)}, ${Math.round(lengths.reduce((a, b) => a + b, 0) / (lengths.length || 1))} characters a line; ${seen.requests} requests, ${(seen.bytes / 1e6).toFixed(1)} MB, ${Math.round((Date.now() - started) / 1000)} s`);
  break;
}
process.exit(0);
