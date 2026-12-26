// A small MKV writer for tests (not a test itself).
//
//   const { buffer, segmentStart, clusters, blocks } = makeMkv({
//     durationMs: 60_000,
//     video: { defaultDuration: 41_708_333 },            // ns per frame; null = no video track
//     tracks: [{ n: 2, codec: 'S_TEXT/UTF8', language: 'eng', ietf, name, forced, sdh, zlib, strip }],
//     events: [{ track: 2, startMs: 1000, endMs: 3000, data: 'Line one' }],   // endMs null = no duration
//   });
//
// Each event becomes a block in a cluster (a new cluster every `clusterMs`) and an entry
// in the index; the video gets one entry per cluster. `zlib` deflates the data and `strip`
// (a Buffer the data starts with) is cut off, as a real muxer does. `clusters` lists
// { pos, dataStart }, `blocks` lists { track, startMs, clusterPos, relPos, data } with
// `data` as stored. `read(buffer)` gives a `read` for readMkv that records its calls.
//
// Options for odd files:
//   seekHead: false            no SeekHead
//   secondSeekHead: true       the index is only listed by a second SeekHead at the end
//   late: ['info', 'tracks']   these come after the clusters
//   unknown: ['segment', 'seekHead', 'info', 'tracks', 'cluster', 'cues']   written with unknown size
//   cues: false                no index
//   indexSubtitles: false      the index covers the video only
//   relative: false            no CueRelativePosition
//   scale: 1_000_000           TimestampScale in ns
//   padding: 0                 bytes of Void before the first cluster
//   docType: 'matroska'
import { deflateSync } from 'node:zlib';

const bytesOf = (n) => {
  const out = [];
  do { out.unshift(n % 256); n = Math.floor(n / 256); } while (n);
  return Buffer.from(out);
};

export function vint(n) {
  let length = 1;
  while (n >= 2 ** (7 * length) - 1) length++;
  const out = Buffer.alloc(length);
  let rest = n;
  for (let i = length - 1; i >= 0; i--) { out[i] = rest % 256; rest = Math.floor(rest / 256); }
  out[0] |= 0x80 >> (length - 1);
  return out;
}

const UNKNOWN = Buffer.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);

export function element(id, payload, { unknown = false } = {}) {
  const data = Array.isArray(payload) ? Buffer.concat(payload) : payload;
  return Buffer.concat([bytesOf(id), unknown ? UNKNOWN : vint(data.length), data]);
}

export const uintElement = (id, n) => element(id, bytesOf(n));
export const stringElement = (id, s) => element(id, Buffer.from(s, 'utf8'));
// Positions are written 8 bytes wide, so that the layout does not depend on their values.
const positionElement = (id, n) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(n));
  return element(id, b);
};

export function trackEntry(t) {
  const parts = [uintElement(0xd7, t.n), uintElement(0x83, t.type ?? 0x11), stringElement(0x86, t.codec ?? 'S_TEXT/UTF8'), ...(t.header ? [element(0x63a2, Buffer.from(t.header))] : [])];
  if (t.language !== undefined) parts.push(stringElement(0x22b59c, t.language));
  if (t.ietf !== undefined) parts.push(stringElement(0x22b59d, t.ietf));
  if (t.name !== undefined) parts.push(stringElement(0x536e, t.name));
  if (t.forced !== undefined) parts.push(uintElement(0x55aa, t.forced ? 1 : 0));
  if (t.sdh !== undefined) parts.push(uintElement(0x55ab, t.sdh ? 1 : 0));
  if (t.defaultDuration) parts.push(uintElement(0x23e383, t.defaultDuration));
  const encodings = [...(t.encodings ?? [])];
  if (t.strip) encodings.push({ algo: 3, settings: t.strip });
  if (t.zlib) encodings.push({ algo: 0 });
  if (encodings.length) {
    parts.push(element(0x6d80, encodings.map((e) => element(0x6240, [
      ...(e.scope === undefined ? [] : [uintElement(0x5032, e.scope)]),
      ...(e.type === undefined ? [] : [uintElement(0x5033, e.type)]),
      element(0x5034, [uintElement(0x4254, e.algo ?? 0), ...(e.settings ? [element(0x4255, e.settings)] : [])]),
    ]))));
  }
  return element(0xae, parts);
}

export function read(buffer) {
  const fn = async (offset, length) => {
    fn.calls.push({ offset, length });
    return buffer.subarray(offset, offset + length);
  };
  fn.calls = [];
  return fn;
}

export function makeMkv({
  tracks = [], events = [], video = { defaultDuration: 41_708_333 }, durationMs = 60_000, scale = 1_000_000,
  clusterMs = 5000, seekHead = true, secondSeekHead = false, late = [], unknown = [], cues = true,
  indexSubtitles = true, relative = true, padding = 0, docType = 'matroska',
} = {}) {
  const ticks = (ms) => Math.round((ms * 1e6) / scale);
  const is = (name) => ({ unknown: unknown.includes(name) });
  const videoTrack = video ? { n: 1, type: 1, codec: 'V_MPEGH/ISO/HEVC', ...video } : null;

  const info = element(0x1549a966, [
    uintElement(0x2ad7b1, scale),
    ...(durationMs === null ? [] : [element(0x4489, (() => { const b = Buffer.alloc(8); b.writeDoubleBE((durationMs * 1e6) / scale); return b; })())]),
  ], is('info'));
  const trackList = element(0x1654ae6b, [...(videoTrack ? [videoTrack] : []), ...tracks].map(trackEntry), is('tracks'));

  // Clusters: one per `clusterMs` that has something in it.
  const groups = new Map();
  for (const e of [...events].sort((a, b) => a.startMs - b.startMs)) {
    const key = Math.floor(e.startMs / clusterMs);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  if (!groups.size) groups.set(0, []);
  const built = [...groups].map(([key, list]) => {
    const time = key * clusterMs;
    const parts = [uintElement(0xe7, ticks(time))];
    let offset = parts[0].length;
    const block = (track, startMs, frame) => {
      const at = Buffer.alloc(3);
      at.writeInt16BE(ticks(startMs) - ticks(time));
      return element(0xa1, [vint(track), at, frame]);
    };
    const add = (part) => { parts.push(part); offset += part.length; };
    if (videoTrack) add(element(0xa0, block(videoTrack.n, time, Buffer.alloc(16))));
    const blocks = list.map((e) => {
      const t = tracks.find((x) => x.n === e.track);
      let data = Buffer.from(e.data ?? 'x');
      if (t?.strip && data.subarray(0, t.strip.length).equals(t.strip)) data = data.subarray(t.strip.length);
      if (t?.zlib) data = deflateSync(data);
      const relPos = offset;
      add(element(0xa0, [
        block(e.track, e.startMs, data),
        ...(e.endMs == null ? [] : [uintElement(0x9b, ticks(e.endMs) - ticks(e.startMs))]),
      ]));
      return { ...e, relPos, data };
    });
    return { time, blocks, buffer: element(0x1f43b675, parts, is('cluster')) };
  });

  const ids = { info: 0x1549a966, tracks: 0x1654ae6b, cues: 0x1c53bb6b, seekHead: 0x114d9b74 };
  const seekEntry = (name, at) => element(0x4dbb, [element(0x53ab, bytesOf(ids[name])), positionElement(0x53ac, at)]);
  const makeSeekHead = (names, at) => element(ids.seekHead, names.map((n) => seekEntry(n, at[n] ?? 0)), is('seekHead'));

  const makeCues = (at) => element(ids.cues, built.flatMap((c, i) => {
    const point = (time, track, extra) => element(0xbb, [
      uintElement(0xb3, ticks(time)),
      element(0xb7, [uintElement(0xf7, track), positionElement(0xf1, at.clusters[i] ?? 0), ...extra]),
    ]);
    return [
      ...(videoTrack ? [point(c.time, videoTrack.n, [])] : []),
      ...(indexSubtitles ? c.blocks.map((b) => point(b.startMs, b.track, [
        ...(relative ? [positionElement(0xf0, b.relPos)] : []),
        ...(b.endMs == null ? [] : [uintElement(0xb2, ticks(b.endMs) - ticks(b.startMs))]),
      ])) : []),
    ];
  }), is('cues'));

  const main = ['info', 'tracks', ...(cues && !secondSeekHead ? ['cues'] : []), ...(secondSeekHead ? ['seekHead'] : [])];
  // Two passes: the first finds the positions, the second writes them.
  let at = { clusters: [] };
  let body;
  for (let pass = 0; pass < 2; pass++) {
    const next = { clusters: [] };
    const parts = [];
    let length = 0;
    const add = (name, buf) => {
      if (name) next[name] = length;
      parts.push(buf);
      length += buf.length;
    };
    if (seekHead) add(null, makeSeekHead(main, at));
    if (!late.includes('info')) add('info', info);
    if (!late.includes('tracks')) add('tracks', trackList);
    if (padding) add(null, element(0xec, Buffer.alloc(padding)));
    for (const c of built) {
      next.clusters.push(length);
      add(null, c.buffer);
    }
    if (late.includes('info')) add('info', info);
    if (late.includes('tracks')) add('tracks', trackList);
    if (cues) add('cues', makeCues(at));
    if (secondSeekHead) add('seekHead', makeSeekHead(['cues'], at));
    at = next;
    body = Buffer.concat(parts);
  }

  const ebml = element(0x1a45dfa3, [stringElement(0x4282, docType)]);
  const buffer = Buffer.concat([ebml, element(0x18538067, body, is('segment'))]);
  const segmentStart = buffer.length - body.length;
  const clusters = built.map((c, i) => {
    const pos = segmentStart + at.clusters[i];
    // id (4 bytes), then the size.
    const sizeLength = Math.clz32(buffer[pos + 4]) - 23;
    return { pos, dataStart: pos + 4 + sizeLength };
  });
  const blocks = built.flatMap((c, i) => c.blocks.map((b) => ({
    track: b.track, startMs: b.startMs, clusterPos: clusters[i].pos, relPos: b.relPos, data: b.data,
  })));
  return { buffer, segmentStart, clusters, blocks };
}
