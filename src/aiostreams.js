// The real release name of a scrambled usenet file, from the owner's own
// AIOStreams (optional). It knows both names: the file's and the release's.
// Players only get the file's. Its add-on link (the one used in Nuvio) is
// enough: AIOStreams adds a `streamData` block with both names for a user agent
// starting with "AIO" (its own servers ask each other that way; read in its
// source, packages/server/src/routes/stremio/stream.ts, 21 Dec 2026).
// The link is private, so no address or error text is ever logged.
import { config } from './config.js';
import { videoKey, isEpisode } from './episode.js';

const USER_AGENT = 'AIO-release-names (bilingual-subs)';
const TIMEOUT_MS = 15000;
const MAX_BYTES = 8_000_000;

// The link as pasted -> its base address, or null when it is not an add-on link.
export function baseOf(link) {
  try {
    const u = new URL(String(link).trim().replace(/^stremio:\/\//i, 'https://'));
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null;
    const m = /^(\/.+)\/manifest\.json$/.exec(u.pathname);
    return m ? `${u.origin}${m[1]}` : null;
  } catch {
    return null;
  }
}

async function getJson(url, timeoutMs) {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  // Counted while it arrives; leaving the loop early cancels the rest.
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error('answer too large');
    chunks.push(chunk);
  }
  return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)));
}

// What may be logged about a failure.
const reason = (e) => (/^HTTP \d+$|^answer too large$/.test(e.message) ? e.message : e.name === 'TimeoutError' ? 'timed out' : e.name === 'SyntaxError' ? 'not JSON' : e.cause?.code || 'no connection');

// Whether a pasted link answers as a stream add-on.
export async function testLink(link) {
  const base = baseOf(link);
  if (!base) return false;
  try {
    const m = await getJson(`${base}/manifest.json`, TIMEOUT_MS);
    return Array.isArray(m?.resources) && m.resources.some((r) => (r?.name || r) === 'stream');
  } catch {
    return false;
  }
}

// { names } the release names listed for exactly this file name, or { error }.
export async function releaseNames(video, filename, timeoutMs = TIMEOUT_MS) {
  const base = baseOf(config.aiostreamsUrl);
  if (!base) return { error: 'not set up' };
  try {
    const got = await getJson(`${base}/stream/${isEpisode(video) ? 'series' : 'movie'}/${encodeURIComponent(videoKey(video))}.json`, timeoutMs);
    if (!Array.isArray(got?.streams)) return { error: 'no list of streams' };
    const names = got.streams
      .map((s) => s?.streamData)
      .filter((d) => d && d.filename === filename && typeof d.folderName === 'string')
      .map((d) => d.folderName.trim());
    return { names: [...new Set(names)], listed: got.streams.length, withData: got.streams.some((s) => s?.streamData) };
  } catch (e) {
    return { error: reason(e) };
  }
}

// The title's stream entries as AIOStreams lists them (with `streamData`), for
// src/ruler.js: { streams } or { error }. The entries hold private addresses:
// none of them may be logged or saved.
export async function listStreams(video, timeoutMs = TIMEOUT_MS) {
  const base = baseOf(config.aiostreamsUrl);
  if (!base) return { error: 'not set up' };
  try {
    const got = await getJson(`${base}/stream/${isEpisode(video) ? 'series' : 'movie'}/${encodeURIComponent(videoKey(video))}.json`, timeoutMs);
    return Array.isArray(got?.streams) ? { streams: got.streams } : { error: 'no list of streams' };
  } catch (e) {
    return { error: reason(e) };
  }
}
