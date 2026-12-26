// Reads the words of a text subtitle built into an MKV, gently (v0.21-M1).
// The lines are scattered through the file: each event of a track (src/mkv.js)
// gives a cluster position and the block's place inside the cluster.
// `read(offset, length)` resolves to a Buffer, shorter at the end of the file;
// a refusal is an error with `status` 429 or 503.
// Only counts and status numbers are logged, never an error's text: it may
// hold the stream's address.
import { inflateSync } from 'node:zlib';
import { classify } from './detect.js';
import { splitAss } from './signs.js';

const CODECS = new Set(['S_TEXT/UTF8', 'S_TEXT/ASS', 'S_TEXT/SSA', 'S_TEXT/WEBVTT']);
const AT_ONCE = 2;
const REFUSED = new Set([429, 503]);
const REFUSED_WAITS = [30_000, 120_000];
const MAX_FAILURES = 3; // in a row, other than refusals
const LINE_BYTES = 2048;
const SHARE_BYTES = 64 * 1024; // lines closer than this share a request
const MAX_REQUEST = 256 * 1024;
const MAX_BLOCK = 64 * 1024;
const WALK_BYTES = 4096;
const PEEK_BYTES = 48; // enough to tell whose block it is
const MAX_STEPS = 20;
const HEAD_BYTES = 64;
// A cluster's own header: a 4-byte ID and a size of 1 to 8 bytes.
const HEADER_LENGTHS = [5, 6, 7, 8, 9, 10, 11, 12];
const SLACK = HEADER_LENGTHS.at(-1) - HEADER_LENGTHS[0];
const NEAR_MS = 500;
const DEFAULT_MS = 4000;

const CLUSTER = 0x1f43b675;
const TIMESTAMP = 0xe7;
const SIMPLE_BLOCK = 0xa3;
const BLOCK_GROUP = 0xa0;
const BLOCK = 0xa1;
const BLOCK_DURATION = 0x9b;

// --- Matroska elements ---

// A variable-length number at `at`, or null when it is cut off or broken.
// `keep` leaves the length marker in (element IDs).
function vint(buf, at, keep = false) {
  const first = buf[at];
  if (!first) return null;
  const length = Math.clz32(first) - 23;
  if (at + length > buf.length) return null;
  let value = keep ? first : first & (0xff >> length);
  let unknown = value === 0xff >> length;
  for (let i = 1; i < length; i++) {
    value = value * 256 + buf[at + i];
    unknown &&= buf[at + i] === 0xff;
  }
  return { value: !keep && unknown ? null : value, length };
}

// { id, size (null = unknown), data (where the content starts), end }
function element(buf, at) {
  const id = vint(buf, at, true);
  const size = id && vint(buf, at + id.length);
  if (!size) return null;
  const data = at + id.length + size.length;
  return { id: id.value, size: size.value, data, end: size.value == null ? null : data + size.value };
}

const uint = (buf) => buf.reduce((n, b) => n * 256 + b, 0);

// The start of a Block's content: track number, time within the cluster, flags.
function blockHeader(buf, at) {
  const track = vint(buf, at);
  if (!track || at + track.length + 3 > buf.length) return null;
  return { track: track.value, rel: buf.readInt16BE(at + track.length), flags: buf[at + track.length + 2], data: at + track.length + 3 };
}

// Whose block is the element at `at`: { track, rel }, from its first bytes.
function peek(buf, at, el) {
  if (el.id === SIMPLE_BLOCK) return blockHeader(buf, el.data);
  for (let p = el.data; p < Math.min(el.end, buf.length);) {
    const child = element(buf, p);
    if (!child || child.end == null) return null;
    if (child.id === BLOCK) return blockHeader(buf, child.data);
    p = child.end;
  }
  return null;
}

// The whole SimpleBlock or BlockGroup at `at`:
//   { block: { track, rel, laced, payload, duration } }, { need: bytes } when
//   the buffer ends before it does, or {} when there is no block there.
function blockAt(buf, at) {
  const el = element(buf, at);
  if (!el) return buf.length - at < 12 ? { need: LINE_BYTES } : {};
  if ((el.id !== SIMPLE_BLOCK && el.id !== BLOCK_GROUP) || el.end == null || el.end - at > MAX_BLOCK) return {};
  if (el.end > buf.length) return { need: el.end - at };
  let inner = el.id === SIMPLE_BLOCK ? el : null;
  let duration = null;
  if (!inner) {
    for (let p = el.data; p < el.end;) {
      const child = element(buf, p);
      if (!child || child.end == null || child.end > el.end) return {};
      if (child.id === BLOCK) inner = child;
      if (child.id === BLOCK_DURATION) duration = uint(buf.subarray(child.data, child.end));
      p = child.end;
    }
  }
  const header = inner && blockHeader(buf, inner.data);
  if (!header || header.data > inner.end) return {};
  return { block: { track: header.track, rel: header.rel, laced: (header.flags & 0x06) !== 0, payload: buf.subarray(header.data, inner.end), duration } };
}

// A cluster's own header: its length, its time and where it ends.
function clusterHead(buf) {
  const cluster = element(buf, 0);
  if (cluster?.id !== CLUSTER) return null;
  let time = null;
  for (let p = cluster.data; p < buf.length;) {
    const el = element(buf, p);
    if (!el || el.end == null || el.id === SIMPLE_BLOCK || el.id === BLOCK_GROUP) break;
    if (el.id === TIMESTAMP && el.end <= buf.length) {
      time = uint(buf.subarray(el.data, el.end));
      break;
    }
    p = el.end;
  }
  return { length: cluster.data, time, size: cluster.size };
}

// --- text ---

const BROKEN = /[\x00-\x08\x0b\x0c\x0e-\x1f\ufffd]/;
const ENTITIES = { amp: '&', lt: '<', gt: '>', nbsp: ' ', lrm: '', rlm: '' };

const tidy = (text) => text
  .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
  .split(/\r\n|\r|\n/)
  .map((l) => l.trim())
  .filter(Boolean)
  .join('\n');

const ASS = new Set(['S_TEXT/ASS', 'S_TEXT/SSA']);

// The words of one block: '' for an empty line, null when it is garbled. An
// ASS line comes as { style, effect, raw, text, margins }, since which lines
// are dialogue is only known from the whole track (signs.js).
function textOf(payload, track) {
  let text;
  try {
    let bytes = payload;
    if (track.zlib) bytes = inflateSync(bytes, { maxOutputLength: MAX_BLOCK });
    if (track.strip) bytes = Buffer.concat([track.strip, bytes]);
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\0+$/, '');
  } catch {
    return null;
  }
  if (BROKEN.test(text)) return null;
  if (ASS.has(track.codec)) {
    // ReadOrder, Layer, Style, Name, MarginL, MarginR, MarginV, Effect, Text
    const fields = text.split(',');
    if (fields.length < 9) return null;
    const body = fields.slice(8).join(',');
    const words = tidy(body.replace(/\{[^}]*\}/g, '').replace(/\\[Nn]/g, '\n').replace(/\\h/g, ' '));
    return words && { style: fields[2], marginL: fields[4], marginR: fields[5], marginV: fields[6], effect: fields[7], raw: body, text: words };
  }
  if (track.codec === 'S_TEXT/WEBVTT') {
    return tidy(text.replace(/<[^<>]*>/g, '').replace(/&(amp|lt|gt|nbsp|lrm|rlm);/g, (_, name) => ENTITIES[name]));
  }
  return tidy(text.replace(/<\/?[a-z][^<>]*>/gi, '').replace(/\{\\[^}]*\}/g, ''));
}

// --- reading ---

class Stop extends Error {}

// Every request goes through here: paced starts, waits after a refusal, and
// the end of it all (`Stop`) after too many refusals or failures, or an abort.
function gentle(read, { signal, paceMs, sleep, log }) {
  let lastStart = -Infinity;
  let gate = Promise.resolve();
  let pause = null;
  let refusals = 0;
  let failures = 0;
  let stopped = false;
  const timers = new Set();
  const delay = (ms) => new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timers.add(timer);
  });
  let abort;
  const aborted = new Promise((_, reject) => {
    abort = () => reject(new Stop());
  });
  aborted.catch(() => {});
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  const race = (promise) => Promise.race([promise, aborted]);
  const check = () => {
    if (stopped || signal?.aborted) throw new Stop();
  };

  async function request(offset, length) {
    for (;;) {
      check();
      const turn = gate.then(async () => {
        await pause;
        const wait = lastStart + paceMs - Date.now();
        if (wait > 0) await delay(wait);
        lastStart = Date.now();
      });
      gate = turn.catch(() => {});
      await race(turn);
      check();
      const before = refusals;
      try {
        const buf = await race(Promise.resolve(read(offset, length)));
        failures = 0;
        return buf;
      } catch (e) {
        if (e instanceof Stop) throw e;
        if (REFUSED.has(e?.status)) {
          // Two requests refused together are one refusal.
          if (before !== refusals) continue;
          if (refusals === REFUSED_WAITS.length) {
            stopped = true;
            log?.(`Built-in text: refused again (${e.status}), stopping`);
            throw new Stop();
          }
          const ms = REFUSED_WAITS[refusals++];
          log?.(`Built-in text: refused (${e.status}), waiting ${ms / 1000} s`);
          pause = race(Promise.resolve(sleep ? sleep(ms) : delay(ms)));
          pause.catch(() => {});
          continue;
        }
        if (++failures >= MAX_FAILURES) {
          stopped = true;
          log?.(`Built-in text: ${failures} failed requests in a row, stopping`);
          throw new Stop();
        }
        throw e;
      }
    }
  }

  const done = () => {
    for (const timer of timers) clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  };
  return { request, done };
}

// Resolves to { cues: [{ start, end, text }], complete, missing }, and for an
// ASS track `signs` when it has any (signs.js) and, unless every line was read,
// `raw`: its lines as read. `have` and `haveRaw` take the cues and `raw` of an
// earlier, unfinished run. `complete` is false when it stopped
// before every line was tried; `missing` counts the lines not read.
// `sleep` stands in for the waits after a refusal (tests).
export async function readText(read, track, { log, signal, paceMs = 150, have = [], haveRaw = [], onProgress, sleep } = {}) {
  const events = track.events;
  const total = events.length;
  if (track.kind !== 'text' || !CODECS.has(track.codec)) return { cues: [...have], complete: false, missing: total };

  // Lines of an earlier run are skipped. Where only some of the lines with one
  // start time were read, all of them are read again.
  const count = (list, key) => list.reduce((m, x) => m.set(x[key], (m.get(x[key]) || 0) + 1), new Map());
  const read0 = count(have, 'start');
  const here = count(events, 'startMs');
  const todo = events.map((event, i) => ({ event, next: events[i + 1] })).filter(({ event }) => !((read0.get(event.startMs) || 0) >= here.get(event.startMs)));
  const cues = [...have];
  const assLines = [...haveRaw];

  let got = total - todo.length;
  let done = got;
  let reported = Math.floor(done / 50);
  const handled = () => {
    done++;
    if (Math.floor(done / 50) === reported) return;
    reported = Math.floor(done / 50);
    try {
      onProgress?.(done, total);
    } catch {
      // The caller's bookkeeping must not stop the reading.
    }
  };

  const net = gentle(read, { signal, paceMs, sleep, log });
  // A failed request costs its lines; `Stop` ends everything.
  const request = async (offset, length) => {
    try {
      return await net.request(offset, length);
    } catch (e) {
      if (e instanceof Stop) throw e;
      return null;
    }
  };

  // Takes the line's words from its block; false when the block is not ours.
  const take = ({ event, next }, block) => {
    const text = block.laced ? null : textOf(block.payload, track);
    if (text == null) return;
    got++;
    if (!text) return;
    const end = event.endMs ?? (block.duration ? event.startMs + block.duration : Math.min(event.startMs + DEFAULT_MS, next?.startMs > event.startMs ? next.startMs : Infinity));
    if (typeof text === 'string') cues.push({ start: event.startMs, end, text });
    else assLines.push({ start: event.startMs, end, ...text });
  };

  const heads = new Map(); // clusterPos -> promise of its head
  const headOf = (pos) => {
    if (!heads.has(pos)) heads.set(pos, request(pos, HEAD_BYTES).then((buf) => buf && clusterHead(buf)));
    return heads.get(pos);
  };

  // Is this the block the event speaks of? Its cluster's time (timestamps in
  // milliseconds, as nearly all files have) comes from the cluster's head, or
  // else must agree with the other lines of the same cluster.
  const times = new Map(); // clusterPos -> cluster time
  const ours = (block, event, head) => {
    if (block.track !== track.n) return false;
    const implied = event.startMs - block.rel;
    const known = head?.time ?? times.get(event.clusterPos);
    if (known != null ? Math.abs(known - implied) > NEAR_MS : implied < -NEAR_MS) return false;
    times.set(event.clusterPos, known ?? implied);
    return true;
  };

  // The block at `pos`, from `buf` (which starts at `bufPos`) when it is all
  // there, else read on its own, `least` bytes or more.
  async function fetchBlock(pos, buf, bufPos, least = LINE_BYTES) {
    let found = buf && pos >= bufPos && pos < bufPos + buf.length ? blockAt(buf, pos - bufPos) : { need: LINE_BYTES };
    if (found.need) {
      let own = await request(pos, Math.max(least, found.need));
      found = own ? blockAt(own, 0) : {};
      if (found.need > own?.length) {
        own = await request(pos, found.need);
        found = own ? blockAt(own, 0) : {};
      }
    }
    return found.block ?? null;
  }

  // The length of a cluster's header differs from file to file. Found once,
  // from a block that is surely the event's.
  async function headerLength(placed) {
    for (const { event } of placed.slice(0, 3)) {
      const head = await headOf(event.clusterPos);
      if (head?.time == null) continue;
      const block = await fetchBlock(event.clusterPos + head.length + event.relPos);
      if (block && ours(block, event, head)) return head.length;
    }
    return null;
  }

  // Clusters of one file may have headers of different lengths, so a request
  // starts early enough for any of them, and the block is looked for at each
  // before anything more is asked.
  async function shared({ items, pos, length }) {
    const buf = await request(pos, length);
    for (const item of items) {
      const { event } = item;
      const inside = (at) => (buf && at >= pos && at < pos + buf.length ? blockAt(buf, at - pos).block : null);
      let block = null;
      for (const header of [item.header, ...HEADER_LENGTHS]) {
        const found = inside(event.clusterPos + header + event.relPos);
        if (found && ours(found, event)) {
          block = found;
          break;
        }
      }
      if (!block) {
        // A long or cut-off block at the usual place, or else the cluster's
        // own header says where to look.
        let found = await fetchBlock(item.pos, buf, pos);
        if (!found || !ours(found, event)) {
          const head = await headOf(event.clusterPos);
          found = head && head.length !== item.header ? await fetchBlock(event.clusterPos + head.length + event.relPos) : null;
          if (found && !ours(found, event, head)) found = null;
        }
        block = found;
      }
      if (block) take(item, block);
      handled();
    }
  }

  // No place inside the cluster: its blocks are passed one by one, by their
  // headers only, so that no picture data is downloaded.
  async function walk({ items }) {
    const start = items[0].event.clusterPos;
    const wanted = new Set(items);
    const near = events.filter((e) => e.clusterPos === start);
    let buf = await request(start, WALK_BYTES);
    let bufPos = start;
    const head = buf && clusterHead(buf);
    if (head?.time != null) {
      const end = head.size == null ? Infinity : start + head.length + head.size;
      let pos = start + head.length;
      let steps = 0;
      while (wanted.size && pos < end) {
        let at = pos - bufPos;
        let el = at >= 0 && at < buf.length ? element(buf, at) : null;
        const cut = !el || ((el.id === SIMPLE_BLOCK || el.id === BLOCK_GROUP) && at + PEEK_BYTES > buf.length && el.end > buf.length);
        if (cut) {
          if (steps++ >= MAX_STEPS) break;
          buf = await request(pos, PEEK_BYTES);
          bufPos = pos;
          at = 0;
          el = buf && element(buf, 0);
        }
        if (!el || el.end == null || el.id === CLUSTER) break;
        const who = el.id === SIMPLE_BLOCK || el.id === BLOCK_GROUP ? peek(buf, at, el) : null;
        // The nearest line of the cluster, so that a line read before is not
        // taken for a neighbour still wanted.
        const t = who?.track === track.n ? head.time + who.rel : null;
        const d = t == null ? Infinity : Math.min(...near.map((e) => Math.abs(e.startMs - t)));
        const item = d <= NEAR_MS && [...wanted].find(({ event }) => Math.abs(event.startMs - t) === d);
        if (item) {
          wanted.delete(item);
          const block = await fetchBlock(pos, buf, bufPos, 0);
          if (block) take(item, block);
          handled();
        }
        pos = bufPos + el.end;
      }
    }
    for (let i = 0; i < wanted.size; i++) handled();
  }

  let complete = false;
  let unplaced = false; // lines whose place could not be worked out
  try {
    const placed = todo.filter((i) => i.event.relPos != null);
    const length = placed.length ? await headerLength(placed) : null;
    const jobs = [];
    if (length != null) {
      for (const item of placed) {
        item.header = length;
        item.pos = item.event.clusterPos + length + item.event.relPos;
      }
      let group = null;
      let last = 0;
      for (const item of [...placed].sort((a, b) => a.pos - b.pos)) {
        const from = item.event.clusterPos + HEADER_LENGTHS[0] + item.event.relPos;
        if (group && item.pos - last < SHARE_BYTES && from - group.pos + SLACK + LINE_BYTES <= MAX_REQUEST) {
          group.items.push(item);
          group.length = Math.max(group.length, from - group.pos + SLACK + LINE_BYTES);
        } else {
          group = { items: [item], pos: from, length: SLACK + LINE_BYTES, run: shared };
          jobs.push(group);
        }
        last = item.pos;
      }
    } else {
      unplaced = placed.length > 0;
      placed.forEach(handled);
    }
    const clusters = new Map();
    for (const item of todo.filter((i) => i.event.relPos == null)) {
      const pos = item.event.clusterPos;
      if (!clusters.has(pos)) clusters.set(pos, { items: [], run: walk });
      clusters.get(pos).items.push(item);
    }
    jobs.push(...clusters.values());
    jobs.sort((a, b) => a.items[0].event.startMs - b.items[0].event.startMs);

    let at = 0;
    const worker = async () => {
      while (at < jobs.length) {
        const job = jobs[at++];
        await job.run(job);
      }
    };
    // Both are waited for, so that nothing changes after this returns.
    const ended = await Promise.allSettled(Array.from({ length: AT_ONCE }, worker));
    const failed = ended.find((w) => w.status === 'rejected');
    if (failed) throw failed.reason;
    complete = !unplaced;
  } catch (e) {
    if (!(e instanceof Stop)) log?.('Built-in text: gave up on an unexpected error');
  } finally {
    net.done();
  }

  // Which ASS lines are dialogue and which are signs, from all read so far. Where
  // the track's header is not known (mkv.js), the picture size is worked out
  // from the positions. A cue of an earlier run that is among these lines is judged anew.
  let signs = [];
  let all = cues;
  if (ASS.has(track.codec)) {
    const split = splitAss(assLines, { res: track.ass?.res ?? null, styles: new Map(track.ass?.styles) });
    signs = split.signs;
    const known = new Set(assLines.map((l) => `${l.start} ${l.text}`));
    all = [...cues.filter((c) => !known.has(`${c.start} ${c.text}`)), ...split.dialogue.map(({ start, end, text }) => ({ start, end, text }))];
  }

  // Outline and fill layers repeat the same line.
  const seen = new Set();
  const unique = all
    .sort((a, b) => a.start - b.start || a.end - b.end)
    .filter((c) => {
      const key = `${c.start} ${c.end} ${c.text}`;
      return !seen.has(key) && seen.add(key);
    });
  const missing = total - got;
  log?.(`Built-in text: ${got} of ${total} lines read${complete ? '' : ', unfinished'}`);
  const raw = assLines.length && (missing || !complete) ? [...new Map(assLines.map((l) => [JSON.stringify(l), l])).values()] : null;
  return { cues: unique, complete, missing, ...(signs.length ? { signs } : {}), ...(raw ? { raw } : {}) };
}

const MIN_READ = 0.97;
const MAX_HOLE_MS = 5 * 60_000;

// Good enough to use: nearly every line read, no long stretch lost to unread
// lines, and the words in the language the track says.
export function usable({ cues, missing }, track) {
  const total = track.events.length;
  if (!total || !cues.length || (total - missing) / total < MIN_READ) return false;
  if (missing) {
    // A long stretch without a cue although the index lists lines in it.
    const starts = new Set(cues.map((c) => c.start));
    let from = track.events[0].startMs;
    let unread = false;
    for (const { startMs } of track.events) {
      if (!starts.has(startMs)) {
        unread = true;
        continue;
      }
      if (unread && startMs - from > MAX_HOLE_MS) return false;
      from = startMs;
      unread = false;
    }
    if (unread && track.events.at(-1).startMs - from > MAX_HOLE_MS) return false;
  }
  // A copy: classify may take lines out of the list it is given.
  const { lang } = classify([...cues]);
  if (track.lang === 'en') return lang === 'en';
  if (track.lang === 'zh') return lang === 'zh' || lang === 'bilingual';
  return false;
}
