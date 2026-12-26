#!/usr/bin/env node
// Imports the saved YouTube subtitle tracks (see src/youtube.js).
// Usage: node bin/import-tracks.js <tracks.json.gz> [--dry] [--force]
// Writes one <show id>.json.gz per show to TRACKS_DIR. Importing again merges
// by episode: an episode with cues replaces the old one, an empty one never does,
// and one with under 80% of the saved lines only with --force.
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { gunzipSync, gzipSync } from 'node:zlib';
import { config } from '../src/config.js';
import { YOUTUBE_ID } from '../src/episode.js';
import { trackCues, trackFile } from '../src/youtube.js';

const args = process.argv.slice(2);
const dry = args.includes('--dry');
const force = args.includes('--force');
const files = args.filter((a) => a !== '--dry' && a !== '--force');
const stop = (message) => {
  console.error(message);
  process.exit(1);
};
if (files.length !== 1 || files[0].startsWith('--')) stop('Usage: node bin/import-tracks.js <tracks.json.gz> [--dry] [--force]');

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const text = (v) => (typeof v === 'string' ? v : null);
const imdbNumber = (v) => (typeof v === 'string' && /^tt\d+$/.test(v) ? v : null);

let data;
try {
  data = JSON.parse(gunzipSync(await readFile(files[0])).toString('utf8'));
} catch (e) {
  stop(`Cannot read ${files[0]}: ${e.message}`);
}
if (data?.version !== 1 || !isObject(data.shows)) stop('Not a tracks file of version 1');

// The show as saved before, or null. A file that can't be read is replaced only
// by refusing the show: its other episodes would be lost.
async function saved(id) {
  try {
    const show = JSON.parse(gunzipSync(await readFile(trackFile(id))).toString('utf8'));
    if (!isObject(show?.episodes)) throw new Error('no episodes in it');
    return show;
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

const skipped = [];
const total = { shows: 0, episodes: 0, cues: 0 };
let failed = false;
if (!dry) await mkdir(config.tracksDir, { recursive: true });

for (const [id, show] of Object.entries(data.shows)) {
  if (!YOUTUBE_ID.test(id)) {
    skipped.push(`show ${JSON.stringify(id)}: not a show id`);
    continue;
  }
  if (!isObject(show?.episodes)) {
    skipped.push(`show ${id}: no episodes`);
    continue;
  }
  const episodes = {};
  for (const [key, episode] of Object.entries(show.episodes)) {
    if (!/^\d+:\d+$/.test(key)) {
      skipped.push(`${id} ${JSON.stringify(key)}: not an episode number`);
      continue;
    }
    const raw = Array.isArray(episode?.cues) ? episode.cues : [];
    const good = raw.filter((c) => trackCues([c]).length);
    if (good.length < raw.length) skipped.push(`${id} ${key}: ${raw.length - good.length} empty or broken cue(s)`);
    if (!good.length) {
      skipped.push(`${id} ${key}: no cues`);
      continue;
    }
    // "01:04" and "1:4" are the same episode.
    episodes[key.split(':').map(Number).join(':')] = { video: text(episode.video), lang: text(episode.lang), cues: good };
  }
  if (!Object.keys(episodes).length) {
    skipped.push(`show ${id}: nothing to import`);
    continue;
  }
  try {
    const old = await saved(id);
    // A much shorter copy of a saved episode is most likely a broken track.
    for (const [key, episode] of Object.entries(episodes)) {
      const had = old?.episodes[key]?.cues?.length ?? 0;
      if (force || episode.cues.length >= had * 0.8) continue;
      skipped.push(`${id} ${key}: ${episode.cues.length} lines, ${had} saved; kept the saved one (--force replaces it)`);
      delete episodes[key];
    }
    const count = Object.keys(episodes).length;
    const cues = Object.values(episodes).reduce((n, e) => n + e.cues.length, 0);
    const merged = {
      name: text(show.name) || old?.name || null,
      year: text(show.year) || old?.year || null,
      imdb: imdbNumber(show.imdb) || old?.imdb || null,
      episodes: { ...old?.episodes, ...episodes },
    };
    if (show.imdb != null && !imdbNumber(show.imdb)) skipped.push(`${id}: IMDb number ${JSON.stringify(show.imdb)} is not one, ignored`);
    if (!dry) {
      const file = trackFile(id);
      const temp = `${file}.${process.pid}.tmp`;
      try {
        await writeFile(temp, gzipSync(JSON.stringify(merged)));
        await rename(temp, file);
      } finally {
        await rm(temp, { force: true });
      }
    }
    total.shows++;
    total.episodes += count;
    total.cues += cues;
    console.log(`${id}: ${count} episode(s), ${cues} cues${old ? ` (merged with ${Object.keys(old.episodes).length} saved)` : ''}`);
  } catch (e) {
    failed = true;
    skipped.push(`show ${id}: not written: ${e.message}`);
  }
}

console.log(`${dry ? 'Dry run, nothing written. Would import' : 'Imported'} ${total.shows} show(s), ${total.episodes} episode(s), ${total.cues} cues${dry ? '' : ` into ${config.tracksDir}`}`);
if (skipped.length) console.log(`Skipped:\n${skipped.map((s) => `  ${s}`).join('\n')}`);
if (failed) process.exitCode = 1;
