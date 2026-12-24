// Stress run of the real server: mock sites that answer slowly, wrongly or not
// at all (mock.mjs), twelve viewers that give up now and then, and a kill every
// 20 to 35 s. Then the sites get well and every title must end with a subtitle.
// No network, no keys, nothing outside the temp folder.
// Run: node lead/stress/run.mjs [seconds]; the server's log stays in the temp folder.
//   ALASS_PATH: the aligner. STRESS_TRACKS: a folder of saved drama tracks (optional).
// Good: crashes 0, badKinds, neverFinished, tmp and broken all empty.
import { spawn } from 'node:child_process';
import { rmSync, mkdirSync, existsSync, writeFileSync, readdirSync, readFileSync, cpSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url)); const APP = path.join(HERE, '../..'); const WORK = path.join(tmpdir(), 'bisubs-stress'); const DATA = path.join(WORK, 'data'); const CALM = path.join(WORK, 'calm'); const LOG = path.join(WORK, 'server.log'); const PORT = 7391; const SECS = Number(process.argv[2] || 240);
rmSync(DATA, { recursive: true, force: true }); rmSync(CALM, { force: true }); mkdirSync(DATA, { recursive: true });
rmSync(LOG, { force: true });
if (process.env.STRESS_TRACKS) cpSync(process.env.STRESS_TRACKS, `${DATA}/tracks`, { recursive: true });
const env = { PATH: process.env.PATH, DATA_DIR: DATA, PORT: String(PORT), HOST: '127.0.0.1', SELF_CHECK: 'false', OPENSUBTITLES_API_KEY: 'k', ANTHROPIC_API_KEY: 'k', ZHSUB_URL: 'https://zhsub.mock', WYZIE_BASE_URL: 'https://wyzie.mock', TRANSLATE_MONTHLY_LIMIT_USD: '50', ALASS_PATH: process.env.ALASS_PATH || '', STRESS_CALM: CALM, PUBLIC_URL: `http://127.0.0.1:${PORT}` };
let child; let deliberate = false; const crashes = []; let starts = 0; let maxRss = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function start() {
  deliberate = false; starts++;
  child = spawn(process.execPath, ['--import', path.join(HERE, 'mock.mjs'), `${APP}/bin/server.js`], { env, cwd: APP });
  const me = child; let tail = '';
  const eat = (d) => { const s = String(d); tail = (tail + s).slice(-3000); for (const m of s.matchAll(/^RSS (\d+)/gm)) maxRss = Math.max(maxRss, +m[1]); appendFileSync(LOG, s.replace(/^RSS.*\n/gm, '')); };
  child.stdout.on('data', eat); child.stderr.on('data', eat);
  child.on('exit', (code, sig) => { if (!me.wanted) { crashes.push({ code, sig, tail }); console.log('CRASH', code, sig, tail.slice(-1500)); if (!stop) start(); } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/health`)).ok) return; } catch { await sleep(100); } }
}
let stop = false;
const stats = { ok: 0, placeholder: 0, blank: 0, http: {}, slowList: 0, down: 0, listMs: [], bad: [] };
const shows = (process.env.STRESS_TRACKS ? readdirSync(`${DATA}/tracks`) : []).slice(0, 8).map((f) => f.replace('.json.gz', ''));
const titles = [...Array.from({ length: 24 }, (_, i) => ['movie', `tt${String(1001 + i).padStart(7, '0')}`, `Mock.Film.1999.WEB-${i}.mkv`]), ...Array.from({ length: 10 }, (_, i) => ['series', `tt${String(2001 + i).padStart(7, '0')}:1:${1 + (i % 3)}`, `Mock.S01E0${1 + (i % 3)}.mkv`]), ...shows.flatMap((s) => [1, 2].map((e) => ['series', `${s}:1:${e}`, null]))];
const UA = ['Nuvio/1.1.1', 'Nuvio/1.1.1', 'NuvioTV/1.2.0-beta', 'Nuvio/42 CFNetwork/3860', 'Mozilla/5.0 Stremio'];
const get = async (url, ua, ms = 25000, cut = 0) => { const c = new AbortController(); const t = setTimeout(() => c.abort(), cut || ms); try { const r = await fetch(url, { headers: { 'user-agent': ua, 'x-forwarded-for': `10.0.0.${1 + Math.floor(Math.random() * 5)}` }, signal: c.signal }); return { status: r.status, body: await r.text(), cc: r.headers.get('cache-control') }; } finally { clearTimeout(t); } };
const kind = (b) => (!b.trim() ? 'blank' : /being prepared|being translated|being tran|No Chinese subtitles were|No other Chinese|Temporary subtitles|English is still/.test(b) ? 'placeholder' : 'ok');
async function viewer(t, chaos) {
  const [type, id, file] = t; const ua = UA[Math.floor(Math.random() * UA.length)];
  const extra = file ? `/filename=${encodeURIComponent(file)}` : '';
  const t0 = Date.now(); const l = await get(`http://127.0.0.1:${PORT}/subtitles/${type}/${encodeURIComponent(id)}${extra}.json`, ua, 30000);
  const ms = Date.now() - t0; stats.listMs.push(ms); stats.http[l.status] = (stats.http[l.status] || 0) + 1;
  if (l.status !== 200) { stats.bad.push(['list', id, l.status]); return null; }
  const subs = JSON.parse(l.body).subtitles; if (!subs.length) return 'none';
  const s = chaos ? subs[Math.floor(Math.random() * subs.length)] : subs[0];
  for (let i = 0; i < 3; i++) {
    const cut = chaos && Math.random() < 0.15 ? 200 + Math.random() * 6000 : 0;
    const r = await get(s.url, ua, 25000, cut); stats.http[r.status] = (stats.http[r.status] || 0) + 1;
    if (r.status !== 200) { stats.bad.push(['sub', s.url.slice(-60), r.status]); return null; }
    const k = kind(r.body); stats[k]++;
    if (k !== 'ok') { if (/max-age=[1-9]/.test(r.cc || '')) stats.bad.push(['placeholder cached', id, r.cc]); if (k === 'blank') continue; }
    else if (!/-->/.test(r.body) && !/Dialogue:/.test(r.body)) stats.bad.push(['not a subtitle', id, r.body.slice(0, 80)]);
    return k === 'ok' ? r.body : k;
  }
  return 'blank';
}
await start();
const end = Date.now() + SECS * 1000;
const worker = async () => { while (Date.now() < end) { try { await viewer(titles[Math.floor(Math.random() * titles.length)], true); } catch { stats.down++; await sleep(150); } if (Math.random() < 0.05) await get(`http://127.0.0.1:${PORT}/${['sub/x/y.srt', 'sub/tt1/%E0%A4%A.srt', 'subtitles/movie/%00.json', 'subtitles/series/huayu-t1:9999:0.json', 'configure', 'report'][Math.floor(Math.random() * 6)]}`, 'x').catch(() => {}); await sleep(Math.random() * 300); } };
const killer = async () => { while (Date.now() < end - 15000) { await sleep(20000 + Math.random() * 15000); const c = child; c.wanted = true; const gone = new Promise((r) => c.on('exit', r)); const how = Math.random() < 0.6 ? 'SIGKILL' : 'SIGTERM'; c.kill(how); const t = Date.now(); await gone; if (Date.now() - t > 9000) stats.bad.push(['slow stop', how, Date.now() - t]); await start(); } };
await Promise.all([...Array.from({ length: 12 }, worker), killer()]);
writeFileSync(CALM, '');
console.log('storm over', JSON.stringify({ ...stats, listMs: undefined, bad: stats.bad.length }), 'starts', starts);
await sleep(20000);
// Calm: every title must end with a proper subtitle.
for (const f of readdirSync(`${DATA}/results`)) if (f.endsWith('.fail.json')) rmSync(`${DATA}/results/${f}`);
const left = [];
for (const t of titles) { let r; for (let i = 0; i < 4; i++) { try { r = await viewer(t, false); } catch (e) { r = e.message; } if (r && r.length > 500) break; await sleep(2500); } if (!r || r.length <= 500) left.push([t[1], r]); }
await sleep(3000);
const files = []; const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(path.join(d, e.name)) : files.push(path.join(d, e.name)); }; walk(DATA);
const broken = files.filter((f) => f.endsWith('.json')).filter((f) => { try { JSON.parse(readFileSync(f, 'utf8')); return false; } catch { return true; } });
const ms = stats.listMs.sort((a, b) => a - b);
console.log(JSON.stringify({ crashes: crashes.length, starts, maxRss, list: { n: ms.length, p50: ms[ms.length >> 1], p95: ms[Math.floor(ms.length * 0.95)], max: ms.at(-1) }, ok: stats.ok, placeholder: stats.placeholder, blank: stats.blank, down: stats.down, http: stats.http, badKinds: stats.bad.slice(0, 15), neverFinished: left, tmp: files.filter((f) => f.endsWith('.tmp')).slice(0, 10), broken }, null, 1));
stop = true; child.wanted = true; child.kill('SIGKILL'); process.exit(0);
