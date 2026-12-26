import AdmZip from 'adm-zip';
import iconv from 'iconv-lite';
import { config } from './config.js';
import { createExtractorFromData } from 'node-unrar-js';
import SevenZip from '7z-wasm';

const SUB_EXT = /\.(srt|ass|ssa|vtt)$/i;
export const isSubtitleName = (name) => SUB_EXT.test(name || '');

// Whether a downloaded file is a subtitle at all, as opposed to an error page
// or a "limit reached" message sent with a 200. Works on raw bytes: the markers
// are ASCII in every encoding we read (NULs dropped for UTF-16).
export function looksLikeSubtitle(buf) {
  const head = buf.subarray(0, 200000).toString('latin1').replace(/\0/g, '');
  return head.includes('-->') || /^\s*Dialogue\s*:/im.test(head);
}

const isZip = (b) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b;
const isRar = (b) => b.length > 7 && b.subarray(0, 4).toString('latin1') === 'Rar!';
const is7z = (b) => b.length > 6 && b[0] === 0x37 && b[1] === 0x7a && b[2] === 0xbc;

// Real subtitle files are well under a megabyte; one that is much larger is
// not a subtitle, or is an archive made to unpack to something huge.
const fits = (bytes) => !(bytes > config.maxSubtitleBytes);

// An archive made to fill memory or disk is refused before anything is
// unpacked, by what its own listing declares. A season pack has at most some
// 500 entries, a few hundred KB each.
const MAX_ENTRIES = 1000;
const MAX_UNPACKED_FILES = 40; // all entries together, in per-file limits (200 MB)
function refuseHuge(entries, bytes) {
  if (entries > MAX_ENTRIES) throw new Error(`archive refused: more than ${MAX_ENTRIES} entries`);
  if (bytes > config.maxSubtitleBytes * MAX_UNPACKED_FILES) throw new Error(`archive refused: unpacks to ${bytes} bytes`);
}

// Chinese zips often store names in GBK without the UTF-8 flag, and adm-zip
// reads every name as UTF-8, so "第06集.srt" comes out as garbage and no
// longer matches the episode. A name that is not valid UTF-8 is read as GBK.
function zipEntryName(entry) {
  const raw = entry.rawEntryName;
  if (!raw?.length) return entry.entryName;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch {
    return iconv.decode(raw, 'gbk');
  }
}

// Returns [{ name, data }] of subtitle files. Plain subtitle buffers pass through.
export async function extractArchive(name, buf) {
  if (isZip(buf)) {
    const zip = new AdmZip(buf);
    // The count first: reading the list of a huge one already costs memory.
    refuseHuge(zip.getEntryCount(), 0);
    const entries = zip.getEntries();
    refuseHuge(entries.length, entries.reduce((n, e) => n + e.header.size, 0));
    return entries
      .map((e) => ({ e, name: zipEntryName(e) }))
      .filter(({ e, name }) => !e.isDirectory && isSubtitleName(name) && fits(e.header.size))
      .map(({ e, name }) => ({ name, data: e.getData() }))
      .filter((f) => fits(f.data.length));
  }
  if (isRar(buf)) {
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const extractor = await createExtractorFromData({ data: ab });
    // Read to the end, which also closes the archive.
    let entries = 0;
    let bytes = 0;
    for (const h of extractor.getFileList().fileHeaders) {
      entries++;
      bytes += h.unpSize;
    }
    refuseHuge(entries, bytes);
    const { files } = extractor.extract({ files: (h) => !h.flags.directory && isSubtitleName(h.name) && fits(h.unpSize) });
    return [...files].map((f) => ({ name: f.fileHeader.name, data: Buffer.from(f.extraction) }));
  }
  if (is7z(buf)) return extract7z(buf);
  return fits(buf.length) ? [{ name, data: buf }] : [];
}

// Lists the archive (nothing is unpacked) and refuses a huge one. A separate
// instance, as one is not made to be run twice.
async function check7z(buf) {
  let listing = false;
  let entries = 0;
  let bytes = 0;
  const print = (line) => {
    // What is above the dashes describes the archive file itself.
    if (line.startsWith('----------')) listing = true;
    else if (!listing) return;
    else if (line.startsWith('Path = ')) entries++;
    else if (line.startsWith('Size = ')) bytes += Number(line.slice(7)) || 0;
  };
  const sz = await SevenZip({ print, printErr: () => {} });
  sz.FS.writeFile('/in.7z', new Uint8Array(buf));
  sz.callMain(['l', '-slt', '/in.7z']);
  refuseHuge(entries, bytes);
}

// 7-Zip compiled to WASM: runs inside Node, nothing installed on the system.
// A fresh instance per archive, since the emscripten FS is global state.
async function extract7z(buf) {
  await check7z(buf);
  const sz = await SevenZip({ print: () => {}, printErr: () => {} });
  sz.FS.mkdir('/work');
  sz.FS.writeFile('/work/in.7z', new Uint8Array(buf));
  sz.callMain(['x', '/work/in.7z', '-o/work/out', '-y']);
  const out = [];
  const walk = (dir, rel) => {
    let names;
    try {
      names = sz.FS.readdir(dir);
    } catch {
      return;
    }
    for (const n of names) {
      if (n === '.' || n === '..') continue;
      const p = `${dir}/${n}`;
      const r = rel ? `${rel}/${n}` : n;
      if (sz.FS.isDir(sz.FS.stat(p).mode)) walk(p, r);
      else if (isSubtitleName(n) && fits(sz.FS.stat(p).size)) out.push({ name: r, data: Buffer.from(sz.FS.readFile(p)) });
    }
  };
  walk('/work/out', '');
  return out;
}
