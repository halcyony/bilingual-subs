#!/usr/bin/env node
// Records which subtitle files the pipeline picks for a fixed list of real
// titles, so a change can be checked before and after. Never machine-translates.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const USAGE = `Usage: node bin/compare-titles.js [options]

Runs the pipeline on every title in test/real-titles.json (no machine
translation) and writes a snapshot of the choices made.

Options:
  --offline            download nothing: files not in the download cache are
                       recorded as "not cached" (keeps OpenSubtitles quota)
  --compare <old.json> print only the titles whose choices differ from that
                       snapshot; exit 1 if any differ
  --against <new.json> with --compare: compare against this snapshot instead
                       of running the pipeline
  --out <file>         where to write the snapshot (default
                       lead/regress/<yyyy-mm-dd>.json; with --compare, only
                       written when --out is given)
  --titles <file>      title list (default test/real-titles.json)
  --pause <seconds>    wait between titles (default 15); a title where a
                       source failed is run once more after 60 s
  --verbose            print the pipeline's log
  -h, --help`;

// The fields that make up a "choice". Sources and "not cached" are recorded
// for reading but do not count as a difference.
const CHOICE = ['mode', 'chosen', 'reference', 'cues', 'altShiftMs'];

const RETRY_MS = 60000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const keyOf = (t) => (t.release ? `${t.id} ${t.release}` : t.id);

export function diffSnapshots(oldSnap, newSnap) {
  const oldBy = new Map(oldSnap.titles.map((t) => [keyOf(t), t]));
  const newBy = new Map(newSnap.titles.map((t) => [keyOf(t), t]));
  const diffs = [];
  for (const [key, n] of newBy) {
    const o = oldBy.get(key);
    if (!o) {
      diffs.push({ key, only: 'new', new: n });
      continue;
    }
    const fields = CHOICE.filter((f) => JSON.stringify(o[f] ?? null) !== JSON.stringify(n[f] ?? null));
    if (fields.length) diffs.push({ key, fields, old: o, new: n });
  }
  for (const [key, o] of oldBy) if (!newBy.has(key)) diffs.push({ key, only: 'old', old: o });
  return diffs;
}

function printDiffs(diffs) {
  for (const d of diffs) {
    if (d.only) {
      console.log(`${d.key}: only in the ${d.only} snapshot`);
      continue;
    }
    console.log(`${d.key}:`);
    for (const f of d.fields) console.log(`  ${f}: ${JSON.stringify(d.old[f] ?? null)} -> ${JSON.stringify(d.new[f] ?? null)}`);
    const failed = (t) => Object.keys(t.sources?.failed || {}).join(', ') || 'none';
    if (failed(d.old) !== failed(d.new)) console.log(`  (sources that failed: old ${failed(d.old)}; new ${failed(d.new)})`);
    if (d.new.notCached?.length) console.log(`  (new run: ${d.new.notCached.length} file(s) not cached: ${d.new.notCached.join(', ')})`);
    for (const [when, t] of [['old', d.old], ['new', d.new]]) {
      const f = Object.keys(t.downloadFailed || {});
      if (f.length) console.log(`  (${when} run: ${f.length} download(s) failed: ${f.join(', ')})`);
      const a = Object.keys(t.alignFailed || {});
      if (a.length) console.log(`  (${when} run: ${a.length} alignment(s) failed: ${a.join(', ')})`);
    }
  }
}

async function snapshotTitle(t, { offline, verbose }) {
  const { run } = await import('../src/pipeline.js');
  const { parse } = await import('../src/subtitle.js');
  const { parseVideoId } = await import('../src/episode.js');
  const video = parseVideoId(t.id);
  if (!video) throw new Error(`not an IMDb id or <id>:<season>:<episode>: ${t.id}`);
  const answered = {};
  const failed = {};
  const notCached = [];
  const downloadFailed = {};
  const alignFailed = {};
  const log = (line) => {
    if (verbose) console.log(line);
    // Error messages may run over several lines (an HTTP body).
    const msg = (m) => m[2].trim().split('\n')[0];
    let m = /^\[(\w+)\] (\d+) results$/.exec(line);
    if (m) answered[m[1]] = Number(m[2]);
    m = /^\[(\w+)\] search failed: ([\s\S]*)$/.exec(line);
    if (m) failed[m[1]] = msg(m);
    m = /^ {2}download failed (\S+): ([\s\S]*)$/.exec(line);
    if (m && msg(m) === 'not cached') notCached.push(m[1]);
    else if (m) downloadFailed[m[1]] = msg(m);
    m = /^ {2}align failed (\S+): ([\s\S]*)$/.exec(line);
    if (m) alignFailed[m[1]] = msg(m);
  };
  const entry = { id: t.id, ...(t.release ? { release: t.release } : {}) };
  try {
    const r = await run({ ...video, release: t.release || null, log, translate: false, cacheOnly: offline });
    Object.assign(entry, {
      mode: r.mode,
      chosen: r.chosen?.id ?? null,
      reference: r.reference?.id ?? null,
      cues: r.srt ? parse(r.srt, 'out.srt').length : (r.reference?.cues.length ?? null),
      altShiftMs: r.altShiftMs ?? null,
    });
  } catch (e) {
    Object.assign(entry, { mode: e.code === 'NO_SUBTITLES' ? 'none' : 'error', chosen: null, reference: null, cues: null, altShiftMs: null });
    if (e.code !== 'NO_SUBTITLES') entry.error = e.message;
  }
  entry.sources = { answered, failed };
  if (notCached.length) entry.notCached = notCached;
  if (Object.keys(downloadFailed).length) entry.downloadFailed = downloadFailed;
  if (Object.keys(alignFailed).length) entry.alignFailed = alignFailed;
  return entry;
}

async function main() {
  const { values } = parseArgs({
    options: {
      offline: { type: 'boolean' },
      compare: { type: 'string' },
      against: { type: 'string' },
      out: { type: 'string' },
      titles: { type: 'string' },
      verbose: { type: 'boolean' },
      pause: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  if (values.against && !values.compare) {
    console.error('--against needs --compare');
    return 2;
  }
  const readJson = async (f) => JSON.parse(await readFile(f, 'utf8'));
  const old = values.compare ? await readJson(values.compare) : null;

  let snap;
  if (values.against) {
    snap = await readJson(values.against);
  } else {
    const titles = await readJson(values.titles || path.join(ROOT, 'test', 'real-titles.json'));
    snap = { date: new Date().toISOString(), offline: Boolean(values.offline), titles: [] };
    const pauseMs = Number(values.pause ?? 15) * 1000;
    const opts = { offline: Boolean(values.offline), verbose: Boolean(values.verbose) };
    const failures = (e) => Object.keys(e.sources.failed).length;
    for (const [i, t] of titles.entries()) {
      // assrt (HTTP 509) and SubSource (429) refuse searches that come too
      // fast; a refused search changes what is found, so pause between
      // titles and run a title once more when a source failed.
      if (i > 0) await sleep(pauseMs);
      let entry = await snapshotTitle(t, opts);
      if (failures(entry)) {
        console.log(`${keyOf(t)}: ${Object.keys(entry.sources.failed).join(', ')} failed, trying again in ${RETRY_MS / 1000}s`);
        await sleep(RETRY_MS);
        const again = await snapshotTitle(t, opts);
        if (failures(again) <= failures(entry)) entry = again;
      }
      const failed = Object.keys(entry.sources.failed);
      console.log(`${keyOf(t)}: ${entry.mode}${entry.chosen ? ` ${entry.chosen}` : ''}${entry.reference ? ` + ${entry.reference}` : ''}${entry.notCached ? ` (${entry.notCached.length} not cached)` : ''}${failed.length ? ` (failed: ${failed.join(', ')})` : ''}${entry.error ? ` (${entry.error})` : ''}`);
      snap.titles.push(entry);
    }
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const out = values.out || (old ? null : path.join(ROOT, 'lead', 'regress', `${today}.json`));
    if (out) {
      await mkdir(path.dirname(path.resolve(out)), { recursive: true });
      await writeFile(out, `${JSON.stringify(snap, null, 2)}\n`, 'utf8');
      console.log(`Wrote ${out}`);
    }
  }

  if (!old) return 0;
  const diffs = diffSnapshots(old, snap);
  if (!diffs.length) {
    console.log(`No differences from ${values.compare} (${snap.titles.length} titles)`);
    return 0;
  }
  console.log(`\n${diffs.length} title(s) differ from ${values.compare}:`);
  printDiffs(diffs);
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      console.error(`Error: ${e.message}`);
      process.exit(2);
    },
  );
}
