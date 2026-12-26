// Reads an MKV's subtitle tracks and their times from the index ("Cues"),
// without reading the video. All reading goes through the caller's `read`.
import { Buffer } from 'node:buffer';
import { assHeader } from './signs.js';

const HEAD_BYTES = 700_000; // the first read: header, track list and usually more
const STEP_BYTES = 64 * 1024; // the first read of an element found further on
const MAX_TRACKS = 256;
const MAX_SEEK_HEADS = 4;

const ID = {
  ebml: 0x1a45dfa3, docType: 0x4282,
  segment: 0x18538067,
  seekHead: 0x114d9b74, seek: 0x4dbb, seekId: 0x53ab, seekPosition: 0x53ac,
  info: 0x1549a966, scale: 0x2ad7b1, duration: 0x4489,
  tracks: 0x1654ae6b, track: 0xae, number: 0xd7, type: 0x83, forced: 0x55aa, hearingImpaired: 0x55ab,
  codec: 0x86, codecPrivate: 0x63a2, language: 0x22b59c, ietf: 0x22b59d, name: 0x536e, defaultDuration: 0x23e383,
  encodings: 0x6d80, encoding: 0x6240, encodingScope: 0x5032, encodingType: 0x5033,
  compression: 0x5034, algo: 0x4254, settings: 0x4255,
  cues: 0x1c53bb6b, cuePoint: 0xbb, cueTime: 0xb3, positions: 0xb7, cueTrack: 0xf7,
  cluster: 0xf1, relative: 0xf0, cueDuration: 0xb2,
  clusterElement: 0x1f43b675, chapters: 0x1043a770, tags: 0x1254c367, attachments: 0x1941a469,
};
// An element of unknown size ends where one of these starts.
const TOP = new Set([ID.ebml, ID.segment, ID.seekHead, ID.info, ID.tracks, ID.cues, ID.clusterElement, ID.chapters, ID.tags, ID.attachments]);

// The element header at `at`, or null when there is no complete, valid one.
// `size` is null when the file says "unknown".
function header(buf, at) {
  if (at >= buf.length) return null;
  const idLength = Math.clz32(buf[at]) - 23;
  if (idLength < 1 || idLength > 4 || at + idLength >= buf.length) return null;
  const id = buf.readUIntBE(at, idLength);
  const first = buf[at + idLength];
  const length = Math.clz32(first) - 23;
  if (length < 1 || length > 8 || at + idLength + length > buf.length) return null;
  let size = first & (0xff >> length);
  let unknown = size === 0xff >> length;
  for (let i = 1; i < length; i++) {
    const byte = buf[at + idLength + i];
    size = size * 256 + byte;
    unknown &&= byte === 0xff;
  }
  return { id, at, data: at + idLength + length, size: unknown ? null : size };
}

// Where an element of unknown size ends: at the next top-level element, or at the end of the buffer.
function unknownEnd(buf, from) {
  let at = from;
  while (at < buf.length) {
    const h = header(buf, at);
    if (!h) break;
    if (TOP.has(h.id)) return { end: at, closed: true };
    if (h.size === null) break;
    if (h.data + h.size > buf.length) break;
    at = h.data + h.size;
  }
  return { end: at, closed: false };
}

// The complete children of buf[from, to). Stops at the first broken one.
function* children(buf, from, to) {
  let at = from;
  while (at < to) {
    const h = header(buf, at);
    if (!h || h.size === null || h.data + h.size > to) return;
    yield { id: h.id, data: h.data, end: h.data + h.size };
    at = h.data + h.size;
  }
}

function uint(buf, { data, end }) {
  if (end - data > 8) return null;
  let value = 0;
  for (let i = data; i < end; i++) value = value * 256 + buf[i];
  return Number.isSafeInteger(value) ? value : null;
}

function float(buf, { data, end }) {
  if (end - data === 4) return buf.readFloatBE(data);
  if (end - data === 8) return buf.readDoubleBE(data);
  return null;
}

const string = (buf, { data, end }) => buf.toString('utf8', data, Math.min(end, data + 400)).replace(/\0[\s\S]*$/, '').trim();

// { id: value } for the leaf children named in `kinds`.
function fields(buf, element, kinds) {
  const found = {};
  for (const child of children(buf, element.data, element.end)) {
    const kind = kinds[child.id];
    if (kind) found[child.id] = kind(buf, child) ?? undefined;
  }
  return found;
}

function language(raw, name) {
  const primary = raw.toLowerCase().split(/[-_]/)[0];
  // Muxers leave the default (English) on tracks that only the name shows to be Chinese.
  if (!/^\s*eng(lish)?\b/i.test(name) && /chinese|mandarin|cantonese|中文|中字|中英|简|繁|簡|国语|國語|粤|粵|\bch[st]\b/i.test(name)) return 'zh';
  if (['en', 'eng'].includes(primary)) return 'en';
  if (['zh', 'chi', 'zho', 'cmn', 'yue'].includes(primary)) return 'zh';
  return ['', 'und', 'mis', 'zxx'].includes(primary) ? null : primary;
}

function kindOf(codec) {
  if (/^(S_TEXT\/(UTF8|ASCII|ASS|SSA|WEBVTT|USF)|S_ASS|S_SSA|D_WEBVTT\/.*)$/.test(codec)) return 'text';
  if (/^(S_HDMV\/PGS|S_VOBSUB|S_DVBSUB|S_IMAGE\/BMP)$/.test(codec)) return 'picture';
  return null;
}

// { zlib, strip } of a track, or null when its blocks cannot be decoded here (encrypted, bzlib, lzo).
function encodingsOf(buf, element) {
  const result = { zlib: false, strip: null };
  for (const encoding of children(buf, element.data, element.end)) {
    if (encoding.id !== ID.encoding) continue;
    let scope = 1;
    let type = 0;
    let algo = 0;
    let settings = null;
    for (const child of children(buf, encoding.data, encoding.end)) {
      if (child.id === ID.encodingScope) scope = uint(buf, child);
      if (child.id === ID.encodingType) type = uint(buf, child);
      if (child.id !== ID.compression) continue;
      for (const part of children(buf, child.data, child.end)) {
        if (part.id === ID.algo) algo = uint(buf, part);
        if (part.id === ID.settings) settings = Buffer.from(buf.subarray(part.data, part.end));
      }
    }
    if (!(scope & 1)) continue; // only the codec's private data is encoded
    if (type !== 0) return null;
    if (algo === 0) result.zlib = true;
    else if (algo === 3) result.strip = settings;
    else return null;
  }
  return result;
}

const MAX_STYLES = 300;
// { res, styles: [[name, style]] }, plain so that it can be saved; null when it
// is not a readable header (compressed, damaged).
function trackHeader(bytes) {
  const text = bytes.toString('utf8');
  if (!/\[script info\]/i.test(text)) return null;
  const { res, styles } = assHeader(text);
  return { res, styles: [...styles].slice(0, MAX_STYLES) };
}

function readTracks(buf, element) {
  const tracks = new Map();
  let fps = null;
  let video = false;
  for (const entry of children(buf, element.data, element.end)) {
    if (entry.id !== ID.track) continue;
    const f = fields(buf, entry, {
      [ID.number]: uint, [ID.type]: uint, [ID.forced]: uint, [ID.hearingImpaired]: uint, [ID.defaultDuration]: uint,
      [ID.codec]: string, [ID.language]: string, [ID.ietf]: string, [ID.name]: string,
    });
    if (f[ID.type] === 1 && !video) {
      video = true;
      if (f[ID.defaultDuration] > 0) fps = frameRate(1e9 / f[ID.defaultDuration]);
    }
    const n = f[ID.number];
    const codec = f[ID.codec] ?? '';
    const kind = kindOf(codec);
    if (f[ID.type] !== 0x11 || !n || !kind || tracks.has(n) || tracks.size >= MAX_TRACKS) continue;
    let encoding = { zlib: false, strip: null };
    for (const child of children(buf, entry.data, entry.end)) if (child.id === ID.encodings) encoding = encodingsOf(buf, child);
    if (!encoding) continue;
    const name = f[ID.name] ?? '';
    // An ASS track's header says how large its picture is and where its styles
    // stand (signs.js). Only what is needed of it is kept.
    let ass = null;
    if (/^S_TEXT\/(ASS|SSA)$/.test(codec)) {
      for (const child of children(buf, entry.data, entry.end)) if (child.id === ID.codecPrivate) ass = trackHeader(buf.subarray(child.data, child.end));
    }
    tracks.set(n, {
      n,
      codec,
      kind,
      lang: language(f[ID.ietf] || (f[ID.language] ?? 'eng'), name),
      name,
      forced: f[ID.forced] === 1 || /forced|\bsigns\b/i.test(name),
      sdh: f[ID.hearingImpaired] === 1 || /\bsdh\b|\bcc\b|hearing|[([]hi[)\]]/i.test(name),
      ...encoding,
      ...(ass ? { ass } : {}),
      events: [],
    });
  }
  return { tracks, fps };
}

function frameRate(fps) {
  const usual = [24, 23.976, 25, 29.97].find((r) => Math.abs(fps - r) < 0.002);
  return usual ?? Math.round(fps * 1000) / 1000;
}

function readCues(buf, element, tracks, segmentStart, ms) {
  for (const point of children(buf, element.data, element.end)) {
    if (point.id !== ID.cuePoint) continue;
    let time = null;
    const positions = [];
    for (const child of children(buf, point.data, point.end)) {
      if (child.id === ID.cueTime) time = uint(buf, child);
      if (child.id === ID.positions) positions.push(child);
    }
    if (time === null) continue;
    for (const position of positions) {
      const f = fields(buf, position, { [ID.cueTrack]: uint, [ID.cluster]: uint, [ID.relative]: uint, [ID.cueDuration]: uint });
      const track = tracks.get(f[ID.cueTrack]);
      if (!track || f[ID.cluster] === undefined) continue;
      const startMs = ms(time);
      track.events.push({
        startMs,
        endMs: f[ID.cueDuration] === undefined ? null : startMs + ms(f[ID.cueDuration]),
        clusterPos: segmentStart + f[ID.cluster],
        relPos: f[ID.relative] ?? null,
      });
    }
  }
  for (const track of tracks.values()) track.events.sort((a, b) => a.startMs - b.startMs);
}

/**
 * `read(offset, length)` resolves to a Buffer (shorter at the end of the file).
 * Never fetches by itself: one `read` at a time, `maxBytes` in all, and an error
 * from `read` is passed on to the caller.
 * Resolves to { fps, durationMs, tracks, bytes }, or null when it is not a Matroska file.
 */
export async function readMkv(read, size, { maxBytes = 12_000_000 } = {}) {
  const fileSize = size > 0 ? size : Number.MAX_SAFE_INTEGER;
  let bytes = 0;
  const get = async (offset, length) => {
    const chunk = (await read(offset, length)).subarray(0, length);
    bytes += chunk.length;
    return chunk;
  };

  const headLength = Math.min(HEAD_BYTES, fileSize, maxBytes);
  if (!(headLength > 0)) return null;
  const head = await get(0, headLength);

  const ebml = header(head, 0);
  if (ebml?.id !== ID.ebml || ebml.size === null || ebml.data + ebml.size > head.length) return null;
  const docType = fields(head, { data: ebml.data, end: ebml.data + ebml.size }, { [ID.docType]: string })[ID.docType] ?? 'matroska';
  if (docType !== 'matroska' && docType !== 'webm') return null;

  let segment = header(head, ebml.data + ebml.size);
  while (segment && segment.id !== ID.segment && segment.size !== null) segment = header(head, segment.data + segment.size);
  if (segment?.id !== ID.segment) return null;
  const segmentStart = segment.data;
  const segmentEnd = Math.min(fileSize, segment.size === null ? fileSize : segmentStart + segment.size);

  // Where the elements are, by id: seen in the first read, or listed by a SeekHead.
  const seen = new Map();
  const listed = new Map();
  for (let at = segmentStart; at < Math.min(head.length, segmentEnd);) {
    const h = header(head, at);
    if (!h) break;
    if (!seen.has(h.id)) seen.set(h.id, []);
    seen.get(h.id).push(at);
    if (h.size !== null) at = h.data + h.size;
    else {
      if (h.id === ID.clusterElement) break;
      const { end, closed } = unknownEnd(head, h.data);
      if (!closed) break;
      at = end;
    }
  }

  // The whole element at `at` if it has the wanted id, as { buf, data, end, whole }.
  // null when it is something else or too big for what is left of `maxBytes`.
  const load = async (at, id) => {
    if (!(at >= segmentStart && at < fileSize)) return null;
    let buf = head.subarray(Math.min(at, head.length));
    const extend = async (length) => {
      const more = Math.min(length, fileSize - at) - buf.length;
      if (more <= 0 || more > maxBytes - bytes) return false;
      const chunk = await get(at + buf.length, more);
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      return chunk.length > 0;
    };
    if (buf.length < 12) await extend(Math.min(STEP_BYTES, buf.length + maxBytes - bytes));
    const h = header(buf, 0);
    if (h?.id !== id) return null;
    if (h.size === null) {
      let found = unknownEnd(buf, h.data);
      if (!found.closed && at + buf.length < fileSize) {
        await extend(Math.min(fileSize - at, buf.length + maxBytes - bytes));
        found = unknownEnd(buf, h.data);
      }
      return { buf, data: h.data, end: found.end, whole: found.closed || at + found.end >= fileSize };
    }
    const total = h.data + h.size;
    if (total > buf.length) {
      if (Math.min(total, fileSize - at) - buf.length > maxBytes - bytes) return null;
      await extend(total);
    }
    return { buf, data: h.data, end: Math.min(total, buf.length), whole: total <= buf.length };
  };

  // Follow SeekHeads, including one that points to another.
  const seekHeads = [...(seen.get(ID.seekHead) ?? [])];
  for (let i = 0; i < seekHeads.length && i < MAX_SEEK_HEADS; i++) {
    const element = await load(seekHeads[i], ID.seekHead);
    if (!element) continue;
    const { buf } = element;
    for (const seek of children(buf, element.data, element.end)) {
      if (seek.id !== ID.seek) continue;
      const f = fields(buf, seek, { [ID.seekId]: uint, [ID.seekPosition]: uint });
      const id = f[ID.seekId];
      if (id === undefined || f[ID.seekPosition] === undefined) continue;
      const at = segmentStart + f[ID.seekPosition];
      if (id === ID.seekHead) {
        if (!seekHeads.includes(at)) seekHeads.push(at);
      } else if (!listed.has(id)) listed.set(id, at);
    }
  }

  const find = async (id) => {
    for (const at of new Set([...(seen.get(id) ?? []).slice(0, 1), listed.get(id)])) {
      const element = at === undefined ? null : await load(at, id);
      if (element) return element;
    }
    return null;
  };

  const info = await find(ID.info);
  const f = info ? fields(info.buf, info, { [ID.scale]: uint, [ID.duration]: float }) : {};
  const scale = f[ID.scale] || 1_000_000;
  const ms = (ticks) => Math.round((ticks * scale) / 1e6);
  const durationMs = f[ID.duration] > 0 && Number.isFinite(f[ID.duration]) ? ms(f[ID.duration]) : null;

  const trackList = await find(ID.tracks);
  const { tracks, fps } = trackList ? readTracks(trackList.buf, trackList) : { tracks: new Map(), fps: null };

  if (tracks.size) {
    const cues = await find(ID.cues);
    // Half an index would look like a subtitle that stops early: all or nothing.
    if (cues?.whole) readCues(cues.buf, cues, tracks, segmentStart, ms);
  }
  return { fps, durationMs, tracks: [...tracks.values()], bytes };
}
