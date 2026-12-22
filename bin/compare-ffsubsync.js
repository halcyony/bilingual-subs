import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from '../src/subtitle.js';

const mediaExtensions = new Set(['.mp4', '.mkv', '.mov', '.webm', '.wav', '.flac', '.mp3', '.m4a', '.aac', '.ogg']);
const subtitleExtensions = new Set(['.srt']);
const subprocessVariables = /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|TEMP|TMP|TMPDIR|LANG|LC_ALL|APPDATA|LOCALAPPDATA|USERPROFILE|HOME)$/i;

function isRemote(value) {
  return /^(?:[\\/]{2}|[a-z][a-z\d+.-]+:)/i.test(value);
}

async function localFile(value, extensions) {
  if (!value || isRemote(value) || !extensions.has(path.extname(value).toLowerCase())) {
    throw new Error('Expected a local file with a supported extension.');
  }
  const resolved = await realpath(value);
  if (isRemote(resolved) || !extensions.has(path.extname(resolved).toLowerCase()) || !(await stat(resolved)).isFile()) {
    throw new Error('Expected a local regular file with a supported extension.');
  }
  return resolved;
}

async function readCues(file) {
  const cues = parse(await readFile(file, 'utf8'), '.srt');
  if (!cues.length) throw new Error('Expected a UTF-8 SRT with at least one valid cue.');
  return cues;
}

// Use thirds of the original subtitle timeline. Null marks a window with no cues.
export function summarizeCueStarts(original, changed, baseline = original) {
  if (!original.length || original.length !== changed.length || original.length !== baseline.length ||
      original.some((cue, index) => cue.text !== changed[index].text || cue.text !== baseline[index].text)) {
    return { status: 'not-comparable', reason: 'Cue count, order or text differs.' };
  }
  const end = original.reduce((latest, cue) => Math.max(latest, cue.end), 0);
  const windows = [[], [], []];
  original.forEach((cue, index) => {
    const third = Math.max(0, Math.min(2, Math.floor(cue.start * 3 / end)));
    windows[third].push(changed[index].start - baseline[index].start);
  });
  return {
    status: 'compared',
    cueCount: original.length,
    windows: ['start', 'middle', 'end'].map((window, index) => {
      const shifts = windows[index].sort((a, b) => a - b);
      const middle = Math.floor(shifts.length / 2);
      const median = shifts.length % 2 ? shifts[middle] : (shifts[middle - 1] + shifts[middle]) / 2;
      return { window, cueCount: shifts.length, medianStartDeltaMs: shifts.length ? Math.round(median) : null };
    }),
  };
}

export async function compareFfsubsync({ media, original, alass, executable = 'ffsubsync', prefix = [] }) {
  const reference = await localFile(media, mediaExtensions);
  const input = await localFile(original, subtitleExtensions);
  const alassFile = alass ? await localFile(alass, subtitleExtensions) : null;
  const source = await readCues(input);
  const alassCues = alassFile ? await readCues(alassFile) : null;
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => subprocessVariables.test(name)));
  const outputDir = await mkdtemp(path.join(tmpdir(), 'ffsubsync-comparison-'));
  try {
    const output = path.join(outputDir, 'aligned.srt');
    const result = spawnSync(executable, [...prefix, reference, '-i', input, '-o', output], {
      cwd: outputDir, env, stdio: 'ignore', timeout: 300_000, windowsHide: true,
    });
    if (result.error?.code === 'ENOENT') {
      return { status: 'skipped', reason: 'ffsubsync executable unavailable.' };
    }
    if (result.error?.code === 'ETIMEDOUT') throw new Error('ffsubsync timed out.');
    if (result.error || result.status !== 0) {
      throw new Error(`ffsubsync could not complete (exit ${result.status ?? 'unavailable'}). Check the executable, ffmpeg and local reference format.`);
    }
    const ffsubsyncCues = await readCues(output);
    return {
      status: 'complete',
      ffsubsyncFromOriginal: summarizeCueStarts(source, ffsubsyncCues),
      ...(alassCues && {
        alassFromOriginal: summarizeCueStarts(source, alassCues),
        // Keep windows anchored to the original cue times for both results.
        ffsubsyncMinusAlass: summarizeCueStarts(source, ffsubsyncCues, alassCues),
      }),
    };
  } finally {
    await rm(outputDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [media, original, alass, ...extra] = process.argv.slice(2);
  if (!media || !original || extra.length) {
    console.error('Usage: node bin/compare-ffsubsync.js <local audio or video> <original UTF-8 SRT> [ALASS UTF-8 SRT]');
    process.exitCode = 2;
  } else {
    try {
      console.log(JSON.stringify(await compareFfsubsync({ media, original, alass }), null, 2));
    } catch (error) {
      console.error(error.code ? `Local comparison could not read or write a file (${error.code}).` : error.message);
      process.exitCode = 1;
    }
  }
}
