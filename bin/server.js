#!/usr/bin/env node
import os from 'node:os';
import { readFile, appendFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { config } from '../src/config.js';
import { buildAddon, requestContext, manifest } from '../src/addon.js';
import { addonRouter } from '../src/router.js';
import { ensure, ensureNext, isTranslating, jobKey, otherResult, readSigns, resumeSearches, searchAgain, searchesSettled, stillImproving } from '../src/jobs.js';
import { parse, toSrt } from '../src/subtitle.js';
import { isYouTube, parseVideoId, videoLabel } from '../src/episode.js';
import { chineseCues } from '../src/youtube.js';
import { toAss } from '../src/ass.js';
import { srtWithSigns } from '../src/signs.js';
import { findAlass } from '../src/align.js';
import { preloadAnimeList } from '../src/anime.js';
import { startHousekeeping } from '../src/housekeeping.js';
import { latestReport } from '../src/report.js';
import { findRuler } from '../src/ruler.js';
import { measure } from '../src/measure.js';
import { startRecheck } from '../src/recheck.js';
import { runSelfCheck, selfCheckLine } from '../src/selfcheck.js';
import { pagesRouter } from '../src/pages.js';
import { loadSettings } from '../src/settings.js';

const token = config.addonToken;
const prefix = token ? `/${token}` : '';
const hideToken = (s) => (token ? s.split(token).join('***') : s);

// Everything printed is also appended to logs/addon.log.
const logFile = path.join(config.logsDir, 'addon.log');
mkdirSync(config.logsDir, { recursive: true });
const log = (...a) => {
  const line = `${new Date().toLocaleString('sv-SE')} ${hideToken(a.join(' '))}`; // local time, YYYY-MM-DD HH:MM:SS
  console.log(line);
  appendFile(logFile, `${line}\n`).catch(() => {});
};

// A URL with a broken %-sequence must not throw inside the request logger:
// an exception there would take the whole server down.
const readableUrl = (url) => {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
};

// What the settings page saved wins over the environment, from the start.
loadSettings(log);

const app = express();

// For container health checks; says nothing about the add-on.
app.get('/health', (req, res) => res.type('text/plain').send('ok'));

// One line per request: what was asked, by which app, and how it went.
app.use((req, res, next) => {
  const started = Date.now();
  res.on('finish', () => {
    const ua = (req.get('user-agent') || '-').slice(0, 80);
    log(`HTTP ${req.method} ${readableUrl(req.originalUrl).slice(0, 160)} -> ${res.statusCode} in ${Date.now() - started} ms  [${ua}]`);
  });
  next();
});

const routes = express.Router();

// Remember how the client reached us, so subtitle URLs point back the same way.
routes.use((req, res, next) => {
  const proto = req.get('x-forwarded-proto')?.split(',')[0] || req.protocol;
  const origin = config.publicUrl || `${proto}://${req.get('x-forwarded-host') || req.get('host')}`;
  requestContext.run({ baseUrl: `${origin}${prefix}`, userAgent: req.get('user-agent') || '' }, next);
});

// A one-cue SRT covering the whole film, shown instead of the real file when
// it isn't available yet. Players (Nuvio's PC app especially) freeze while a
// subtitle link is slow, so this link never waits long.
const placeholder = (zh, en) => `1\n00:00:00,000 --> 99:59:59,000\n${zh}\n${en}\n`;
const PREPARING = placeholder('中英字幕准备中…请稍后重新选择', 'Bilingual subtitles are being prepared. Select them again in a few seconds.');
const TRANSLATING = placeholder('无中文字幕，正在用AI翻译（会产生少量费用）…请稍后重新选择', 'No Chinese subtitle exists, so it is being translated with AI (a small cost). Select it again in a minute.');
const FAILED_FOR_NOW = placeholder('字幕暂时无法制作，请一分钟后重新选择', 'The subtitles could not be made just now. Select them again in a minute.');
const NOT_FOUND = placeholder('未找到中文字幕', 'No Chinese subtitles were found for this title.');

const NO_OTHER = placeholder('没有其他中文字幕', 'No other Chinese subtitles were found.');

const timeout = (ms) => new Promise((r) => setTimeout(() => r(null), ms));

// While this file's search runs, a result saved for another copy of the same
// title is shown, with a note every 5 minutes saying so.
const NOTE = '临时字幕，时间可能不准，请稍后重新选择\nTemporary subtitles from another copy, timing may be off. Select them again in a minute.';
const NOTE_EVERY_MS = 5 * 60 * 1000;
const NOTE_MS = 6000;

// A YouTube drama has its Chinese from the start: shown alone meanwhile.
const NO_ENGLISH_YET = '英文字幕准备中，请稍后重新选择\nThe English is still being made. Select the subtitles again in a minute.';

// That subtitle, or null for the placeholder (none saved, or anything wrong).
async function temporary(video, filename) {
  try {
    const youtube = isYouTube(video);
    const other = youtube ? null : await otherResult(video, filename);
    const cues = youtube ? await chineseCues(video, log) : other ? parse(other.srt) : [];
    if (!cues.length) return null;
    const notes = [];
    for (let t = 0; t <= cues.at(-1).start; t += NOTE_EVERY_MS) notes.push({ start: t, end: t + NOTE_MS, text: youtube ? NO_ENGLISH_YET : NOTE });
    return toSrt([...notes, ...cues].sort((a, b) => a.start - b.start));
  } catch (e) {
    log(`  temporary subtitle failed: ${e.message}`);
    return null;
  }
}

// Links from Nuvio's TV app's list (".wait") are answered when the subtitle is
// done, so selecting it once is enough. The app downloads beside the playing
// video, gives up after 15 s without a byte or 25 s in all, and tries 3 times;
// an answer with nothing but blank lines counts as a failed try. So a try gets a
// blank line every 5 s (SRT readers skip them) and ends blank when the subtitle is
// not done, and the third one gets what other players get at once.
const HOLD_TRIES = 3;
const HOLD_BEAT_MS = 5000;
// Viewer's address and link -> { n: blank answers so far, at: when the last one
// ended }. In memory for seconds, never logged. The link itself stays the same per
// title, since Nuvio remembers it.
const holds = new Map();

// The job's result; null when it is still running and the usual stand-in should
// be sent; 'ended' when this request needs nothing more.
async function holdFor(job, req, res) {
  const gone = new Promise((r) => { res.on('close', () => r('ended')); });
  const soon = await Promise.race([job, gone, timeout(config.subWaitMs)]);
  if (soon || !String(req.params.name || '').includes('.wait')) return soon;
  for (const [link, h] of holds) if (Date.now() - h.at > 10000) holds.delete(link);
  const key = `${req.get('x-forwarded-for') || req.ip} ${req.path}`;
  const n = (holds.get(key)?.n || 0) + 1;
  res.set('Access-Control-Allow-Origin', '*');
  res.type('application/x-subrip; charset=utf-8');
  res.set('Cache-Control', 'no-store');
  res.write('\n');
  const beat = setInterval(() => res.write('\n'), HOLD_BEAT_MS);
  const done = await Promise.race([job, gone, timeout(config.subHoldMs - config.subWaitMs)]);
  clearInterval(beat);
  if (done || n >= HOLD_TRIES) {
    holds.delete(key);
    return done;
  }
  holds.set(key, { n, at: Date.now() });
  res.end();
  return 'ended';
}

// The finished SRT, or a temporary one or a placeholder if the search hasn't finished within a
// few seconds. Reselecting later fetches this same link and gets the real file.
// Current links end in /<file>/Chinese-English.zh.srt; the older /<file>.srt
// form is still served, since Nuvio remembers subtitle links per title.
// A link ending in .ass gets the same subtitle, placeholders included, as ASS.
const serveSub = (ass) => async (req, res) => {
  // Movies: tt0111161. Episodes: tt0412142_1_6 (":" written as "_" in links).
  const video = parseVideoId(req.params.videoId.replace(/_/g, ':'));
  if (!video) return res.status(400).end();
  const { file } = req.params;
  const imdbId = videoLabel(video);
  const filename = file === '_' ? null : Buffer.from(file, 'base64url').toString('utf8');
  // A held request has its headers already, and part of its body.
  const set = (name, value) => { if (!res.headersSent) res.set(name, value); };
  const reply = (body) => (res.headersSent ? res.end(body) : res.send(body));
  // ".../Chinese-English.next.zh.srt" is the second best subtitle. It has no
  // temporary stand-in: the viewer has just rejected the usual one.
  if (String(req.params.name || '').includes('.next')) {
    const next = await holdFor(ensureNext(video, filename, log), req, res);
    if (next === 'ended') return undefined;
    set('Access-Control-Allow-Origin', '*');
    set('Content-Type', 'application/x-subrip; charset=utf-8');
    set('Cache-Control', next?.ok ? 'max-age=3600' : 'no-store');
    if (next?.ok) {
      const srt = await readFile(next.file);
      const signs = await readSigns(next.file);
      return reply(signs.length ? srtWithSigns(String(srt), signs) : srt);
    }
    return reply(!next || next.again ? PREPARING : NO_OTHER);
  }
  const result = await holdFor(ensure(video, filename, log), req, res);
  if (result === 'ended') return undefined;
  set('Access-Control-Allow-Origin', '*');
  set('Content-Type', ass ? 'text/x-ssa; charset=utf-8' : 'application/x-subrip; charset=utf-8');
  // ".../Chinese-English.pinyin.zh.ass" and the like are the extra entries.
  const extra = ass && String(req.params.name || '').match(/\.(traditional|pinyin|jyutping)(\.|$)/)?.[1];
  // `signs` (src/signs.js): at their spots in ASS, in free time in SRT.
  const send = async (srt, signs = []) => {
    if (!extra) return reply(ass ? toAss(String(srt), { signs }) : signs.length ? srtWithSigns(String(srt), signs) : srt);
    try {
      const { learnAss } = await import('../src/learn.js');
      return res.send(await learnAss(String(srt), extra, log, signs));
    } catch (e) {
      log(`  ${extra} subtitle failed, sending the usual one: ${e.message}`);
      res.set('Cache-Control', 'no-store');
      return res.send(toAss(String(srt), { signs }));
    }
  };
  // ".../Chinese-English.alt.zh.srt" is the alternative-timing copy; fall back
  // to the main file if there isn't one.
  const wantsAlt = String(req.params.name || '').includes('.alt');
  // A finished file may be kept for an hour; it can still be rebuilt later.
  if (result?.ok) {
    const saved = wantsAlt && result.altFile ? result.altFile : result.file;
    const srt = await readFile(saved);
    const signs = await readSigns(saved);
    // Not while a better one may follow within the minute.
    set('Cache-Control', stillImproving(video, filename) ? 'no-store' : 'max-age=3600');
    return send(srt, signs);
  }
  set('Cache-Control', 'no-store');
  // Not for "not found": only while the search is still running.
  const other = result ? null : await temporary(video, filename);
  if (other) {
    log(`  temporary subtitle for ${imdbId}${isYouTube(video) ? ', Chinese only' : ' from another copy'}: search still running`);
    return send(other);
  }
  if (!result) log(`  placeholder for ${imdbId}: search still running`);
  send(result?.forNow ? FAILED_FOR_NOW : result ? NOT_FOUND : isTranslating(jobKey(video, filename)) ? TRANSLATING : PREPARING);
};
// Express 4 does not catch what an async handler throws: it would end the
// whole server, and every search with it.
const safely = (handler) => (req, res) => handler(req, res).catch((e) => {
  log(`  request failed: ${e.message}`);
  if (res.headersSent) res.end();
  else res.status(500).end();
});
routes.get('/sub/:videoId/:file/:name.srt', safely(serveSub(false)));
routes.get('/sub/:videoId/:file.srt', safely(serveSub(false)));
routes.get('/sub/:videoId/:file/:name.ass', safely(serveSub(true)));

// The latest weekly problem report (src/report.js), for the owner in a
// browser and the lead by fetch. Behind the token like everything else.
const serveReport = (json) => async (req, res) => {
  const rep = await latestReport().catch(() => null);
  res.set('Cache-Control', 'no-store');
  if (!rep || (json && !rep.json)) return res.status(404).type('text/plain').send('No weekly report has been written yet.');
  if (json) return res.type('application/json; charset=utf-8').send(hideToken(rep.json));
  res.type('text/plain; charset=utf-8').send(hideToken(rep.md));
};
routes.get('/report.json', safely(serveReport(true)));
routes.get('/report', safely(serveReport(false)));

// Which commit runs and whether its self-check passed, for the deploy workflow.
// Behind the token, because Pangolin asks for a login everywhere else.
routes.get('/health/deploy', (req, res) => res.set('Cache-Control', 'no-store').type('text/plain').send(selfCheckLine()));

// <token>/status and <token>/settings (src/pages.js). Before the add-on router,
// which would let any origin read them.
routes.use(pagesRouter(log));

routes.get('/', (req, res) => res.redirect(`${prefix}/manifest.json`));
routes.use(addonRouter(buildAddon(log)));

app.use(prefix || '/', routes);
app.use((req, res) => res.status(404).end());

// Imported (by test/addon.js) it only builds the app; run directly it serves.
export { app };
const runDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (runDirectly) start();

function start() {
  let recheck = null;
  const server = app.listen(config.port, config.host, () => {
    const lan = config.host === '127.0.0.1' ? [] : Object.values(os.networkInterfaces())
      .flat()
      .filter((i) => i && i.family === 'IPv4' && !i.internal)
      .map((i) => i.address);
    log(`${manifest.name} v${manifest.version} running`);
    log(`  aligner: ${findAlass() || 'built-in (alass not found)'}`);
    if (config.publicUrl) log(`  public:        ${config.publicUrl}${token ? '/<ADDON_TOKEN>' : ''}/manifest.json`);
    log(`  this machine:  http://127.0.0.1:${config.port}${token ? '/<ADDON_TOKEN>' : ''}/manifest.json`);
    for (const ip of lan) log(`  local network: http://${ip}:${config.port}${token ? '/<ADDON_TOKEN>' : ''}/manifest.json`);

    // Fetch the anime id list now, not inside the first anime request.
    preloadAnimeList(log);
    startHousekeeping(log);
    // Once a week: are the subtitles watched lately still on the video's times?
    recheck = startRecheck({
      // No one is waiting here, so a slow copy is given longer.
      findRuler: (video, opts) => findRuler(video, { ...opts, budgetMs: 30_000 }),
      measure,
      redo: (video, filename, file) => searchAgain(video, filename, log, file),
      log,
    });
    if (config.selfCheck) runSelfCheck({ log }).catch((e) => log(`self-check stopped: ${e.message}`));
    // After the self-check has marked its title as never translated.
    resumeSearches(log).catch((e) => log(`resume failed: ${e.message}`));
  });

  // As PID 1 in a container Node ignores SIGTERM unless it is handled, which
  // makes `docker stop` wait out its 10 s grace period.
  // Searches under way get up to 8 of those 10 s; what is left unfinished is
  // started again by the next run.
  let stopping = false;
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      recheck?.stop();
      const exit = () => process.exit(0);
      const closed = new Promise((r) => server.close(r));
      const searches = searchesSettled();
      if (!searches) {
        closed.then(exit);
        setTimeout(exit, 3000).unref();
        return;
      }
      log(`${signal}: waiting for the running searches`);
      setTimeout(exit, 8000);
      // A moment for the answers that were waiting on them.
      searches.then(() => Promise.race([closed, timeout(500)])).then(exit);
    });
  }
}
