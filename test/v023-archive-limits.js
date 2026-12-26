// An archive with a huge number of entries, or a declared unpacked size far
// over the per-file limit, is refused before it is unpacked; a season pack
// still opens. Run: node test/v023-archive-limits.js
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import SevenZip from '7z-wasm';

const DATA = mkdtempSync(path.join(tmpdir(), 'bisubs-v023-archive-'));
process.env.DATA_DIR = DATA;
process.env.LOGS_DIR = path.join(DATA, 'logs');
process.env.MAX_SUBTITLE_BYTES = '1000';

const { extractArchive } = await import('../src/archive.js');
const SRT = Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nHi\n');
const names = (n) => Array.from({ length: n }, (_, i) => `e${i}.srt`);

const zip = (files) => {
  const z = new AdmZip();
  for (const [name, data] of files) z.addFile(name, data);
  return z.toBuffer();
};

async function sevenZip(files) {
  const sz = await SevenZip({ print: () => {}, printErr: () => {} });
  sz.FS.mkdir('/in');
  sz.FS.chdir('/in');
  for (const [name, data] of files) sz.FS.writeFile(name, data);
  sz.callMain(['a', '/t.7z', '.']);
  return Buffer.from(sz.FS.readFile('/t.7z'));
}

// RAR 4 with stored entries (no tool here writes RAR). `declared` is the
// unpacked size written in the header.
const TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (b) => {
  let c = 0xffffffff;
  for (const x of b) c = TABLE[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const block = (type, flags, rest) => {
  const h = Buffer.alloc(7 + rest.length);
  h[2] = type;
  h.writeUInt16LE(flags, 3);
  h.writeUInt16LE(h.length, 5);
  rest.copy(h, 7);
  h.writeUInt16LE(crc32(h.subarray(2)) & 0xffff, 0);
  return h;
};
const rar = (files) => Buffer.concat([
  Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]),
  block(0x73, 0, Buffer.alloc(6)),
  ...files.flatMap(([name, data, declared = data.length]) => {
    const f = Buffer.alloc(25 + name.length);
    f.writeUInt32LE(data.length, 0);
    f.writeUInt32LE(declared, 4);
    f.writeUInt32LE(crc32(data), 9);
    f[17] = 29;
    f[18] = 0x30;
    f.writeUInt16LE(name.length, 19);
    f.write(name, 25);
    return [block(0x74, 0x8000, f), data];
  }),
  block(0x7b, 0x4000, Buffer.alloc(0)),
]);

let passed = 0;
for (const [kind, make] of [['zip', zip], ['rar', rar], ['7z', sevenZip]]) {
  const pack = await make(names(500).map((n) => [n, SRT]));
  const got = await extractArchive(`pack.${kind}`, pack);
  assert.equal(got.length, 500, `${kind}: a season pack opens`);
  assert.deepEqual(got[0].data, SRT);

  const many = await make(names(1001).map((n) => [n, SRT]));
  await assert.rejects(extractArchive(`many.${kind}`, many), /more than 1000 entries/, `${kind}: too many entries`);

  // 41 files of 1000 bytes: over 40 per-file limits, though each one fits.
  const big = await make([...names(41).map((n) => [n, Buffer.alloc(1000, 'a')])]);
  await assert.rejects(extractArchive(`big.${kind}`, big), /unpacks to 41000 bytes/, `${kind}: too much to unpack`);
  passed++;
  console.log(`ok - ${kind}: a season pack opens, a huge one is refused`);
}

// Only the header claims the size.
await assert.rejects(extractArchive('lie.rar', rar([['a.srt', SRT], ['b.bin', SRT, 3_000_000_000]])), /archive refused/);
console.log(`ok - a declared size is enough to refuse (${passed + 1} checks)`);
