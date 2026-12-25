// Reads an MP4's length and frame rate from its "moov" box, without reading the
// video. All reading goes through the caller's `read`. Text tracks are not read.
import { Buffer } from 'node:buffer';

const WINDOW = 64 * 1024; // the least asked for at once, so that neighbouring boxes cost one read
const MAX_BOXES = 128; // in one place; a damaged file cannot keep the walk going
const FIRST_TYPES = new Set(['ftyp', 'moov', 'mdat', 'free', 'skip', 'wide', 'pnot']);

// As in src/mkv.js: the usual rates are snapped, 24 and 23.976 apart.
function frameRate(fps) {
  const usual = [24, 23.976, 25, 29.97].find((r) => Math.abs(fps - r) < 0.002);
  return usual ?? Math.round(fps * 1000) / 1000;
}

/**
 * `read(offset, length)` resolves to a Buffer (shorter at the end of the file).
 * One `read` at a time, `maxBytes` in all, and an error from `read` is passed on.
 * Resolves to { fps, durationMs, videoMs, tracks: [], bytes }, or null when it is
 * not an MP4. `durationMs` is the whole film's (mvhd), `videoMs` the video
 * track's own (mdhd). What cannot be read for certain is null.
 */
export async function readMp4(read, size, { maxBytes = 12_000_000 } = {}) {
  const fileSize = size > 0 ? size : Number.MAX_SAFE_INTEGER;
  let bytes = 0;
  let held = Buffer.alloc(0);
  let heldAt = 0;

  // Exactly `length` bytes at `offset`, or null.
  const at = async (offset, length) => {
    if (offset >= heldAt && offset + length <= heldAt + held.length) return held.subarray(offset - heldAt, offset - heldAt + length);
    if (offset + length > fileSize || length > maxBytes - bytes) return null;
    const want = Math.min(Math.max(length, WINDOW), fileSize - offset, maxBytes - bytes);
    held = (await read(offset, want)).subarray(0, want);
    heldAt = offset;
    bytes += held.length;
    return held.length >= length ? held.subarray(0, length) : null;
  };

  // The box whose header is at `offset` -> { type, data, end }, or null.
  const box = async (offset, limit) => {
    let head = await at(offset, 8);
    if (!head) return null;
    let length = head.readUInt32BE(0);
    const type = head.toString('latin1', 4, 8);
    let headLength = 8;
    if (length === 1) {
      head = await at(offset, 16);
      if (!head) return null;
      length = Number(head.readBigUInt64BE(8));
      headLength = 16;
    } else if (length === 0) length = limit - offset; // to the end
    if (length < headLength || !Number.isSafeInteger(offset + length)) return null;
    return { type, data: offset + headLength, end: offset + length };
  };

  // The boxes inside `parent`. `broken` is set when they do not fill it properly.
  async function* children(parent, state = {}) {
    let offset = parent.data;
    for (let i = 0; offset < parent.end; i++) {
      const child = i < MAX_BOXES ? await box(offset, parent.end) : null;
      if (!child || child.end > parent.end) {
        state.broken = true;
        return;
      }
      yield child;
      offset = child.end;
    }
  }

  const child = async (parent, type) => {
    for await (const c of children(parent)) if (c.type === type) return c;
    return null;
  };

  // { scale, ms } of an mvhd or mdhd box.
  const times = async (b) => {
    const version = await at(b.data, 1);
    if (!version || version[0] > 1) return null;
    const wide = version[0] === 1;
    const length = wide ? 32 : 20;
    if (b.data + length > b.end) return null;
    const buf = await at(b.data, length);
    if (!buf) return null;
    const scale = buf.readUInt32BE(wide ? 20 : 12);
    const ticks = wide ? buf.readBigUInt64BE(24) : BigInt(buf.readUInt32BE(16));
    const unknown = ticks === (wide ? 0xffffffffffffffffn : 0xffffffffn);
    const ms = scale > 0 && ticks > 0n && !unknown ? Math.round((Number(ticks) * 1000) / scale) : null;
    return { scale, ms };
  };

  // Frames per second from the video track's time-to-sample table.
  const rate = async (mdia, scale) => {
    const minf = await child(mdia, 'minf');
    const stbl = minf && (await child(minf, 'stbl'));
    const stts = stbl && (await child(stbl, 'stts'));
    if (!stts || !(scale > 0) || stts.data + 8 > stts.end) return null;
    const head = await at(stts.data, 8);
    if (!head) return null;
    const length = head.readUInt32BE(4) * 8;
    if (!length || stts.data + 8 + length > stts.end) return null;
    const table = await at(stts.data + 8, length);
    if (!table) return null;
    let samples = 0;
    let ticks = 0;
    for (let i = 0; i < length; i += 8) {
      const count = table.readUInt32BE(i);
      samples += count;
      ticks += count * table.readUInt32BE(i + 4);
    }
    return samples > 0 && ticks > 0 ? frameRate((samples * scale) / ticks) : null;
  };

  // The first box tells whether this is an MP4 at all.
  const first = await box(0, fileSize);
  if (!first || !FIRST_TYPES.has(first.type)) return null;

  const result = { fps: null, durationMs: null, videoMs: null, tracks: [] };
  let moov = null;
  for (let offset = 0, i = 0; i < MAX_BOXES && !moov; i++) {
    const b = await box(offset, fileSize);
    if (!b) break;
    if (b.type === 'moov') moov = b;
    offset = b.end;
  }
  if (!moov || moov.end > fileSize) return { ...result, bytes };

  let video = false;
  const state = {};
  for await (const part of children(moov, state)) {
    // Fragmented: the tables in moov cover only a part of the film.
    if (part.type === 'mvex') return { ...result, fps: null, durationMs: null, videoMs: null, bytes };
    if (part.type === 'mvhd') result.durationMs = (await times(part))?.ms ?? null;
    if (part.type !== 'trak' || video) continue;
    const mdia = await child(part, 'mdia');
    const hdlr = mdia && (await child(mdia, 'hdlr'));
    const kind = hdlr && hdlr.data + 12 <= hdlr.end ? await at(hdlr.data + 8, 4) : null;
    if (kind?.toString('latin1') !== 'vide') continue;
    video = true;
    const mdhd = await child(mdia, 'mdhd');
    const track = mdhd && (await times(mdhd));
    result.videoMs = track?.ms ?? null;
    result.fps = track ? await rate(mdia, track.scale) : null;
  }
  // A moov that does not hold together gives nothing.
  if (state.broken) return { ...result, fps: null, durationMs: null, videoMs: null, bytes };
  return { ...result, bytes };
}
