// End-to-end pipeline run against a stubbed fetch() that mimics the three
// provider APIs (response shapes as documented). No network or keys needed.
// Run: node test/pipeline.mock.js
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import iconv from 'iconv-lite';
import AdmZip from 'adm-zip';
import { toSrt } from '../src/subtitle.js';
import { qualityCase } from './subtitle-quality.js';

// The chunk tests below count in chunks of 120 lines.
process.env.TRANSLATE_CHUNK_LINES = '120';
process.env.OPENSUBTITLES_API_KEY = 'test';
process.env.SUBDL_API_KEY = 'test';
process.env.ASSRT_TOKEN = 'test';
process.env.CACHE_DIR = ''; // no cache: each scenario must really download
process.env.RESULTS_DIR = mkdtempSync(path.join(tmpdir(), 'bisubs-results-'));
process.env.LOGS_DIR = mkdtempSync(path.join(tmpdir(), 'bisubs-logs-')); // job records (src/report.js) and translation spend
process.env.TRANSLATE_MONTHLY_LIMIT_USD = ''; // no cap unless a scenario sets one
// Translation is off unless a scenario turns it on (keys in a local .env must not leak in).
process.env.DEEPL_API_KEY = '';
process.env.ANTHROPIC_API_KEY = '';
// Wyzie is off unless a scenario turns it on.
process.env.WYZIE_API_KEY = '';
process.env.WYZIE_BASE_URL = 'https://wyzie.mock';
process.env.SUBSOURCE_API_KEY = '';
process.env.SUBSOURCE_BASE_URL = 'https://subsource.mock/api/v1';
process.env.ZHSUB_URL = ''; // the scenarios before 24 run without it
process.env.ZHSUB_TIMEOUT_MS = '1500'; // above a retried 5xx (one 500 ms pause)

const zhS = ['你好，我们走吧。', '这个地方真的很安静。', '他说他会回来的。', '希望是一件好事。', '我们在监狱里过了很多年。'];
const zhT = ['你好，我們走吧。', '這個地方真的很安靜。', '他說他會回來的。', '希望是一件好事。', '我們在監獄裡過了很多年。'];
const en = ['Hello, let us go.', 'This place is really quiet.', 'He said he would come back.', 'Hope is a good thing.', 'We spent many years in prison.'];
// Dialogue of some other title.
const enOther = ['The ship leaves at dawn tomorrow.', 'Nobody told me about the storm.', 'Keep your hands off the wheel.', 'There is no map for this sea.', 'We sail north until the ice.'];
const make = (lines, n = 300, offset = 0) => {
  let t = 5000;
  return Array.from({ length: n }, (_, i) => {
    const start = t + offset;
    const dur = 1200 + ((i * 7919) % 2500);
    t += dur + 300 + ((i * 104729) % 4000);
    return { start, end: start + dur, text: lines[i % lines.length] };
  });
};
// Cue timing of some other title: nothing lines up with make().
const makeOther = (lines, n = 260) => {
  let t = 12000;
  return Array.from({ length: n }, (_, i) => {
    const start = t;
    const dur = 700 + ((i * 3571) % 3300);
    t += dur + 200 + ((i * 7477) % 9000);
    return { start, end: start + dur, text: lines[i % lines.length] };
  });
};
const zipOf = (entries) => {
  const z = new AdmZip();
  for (const [name, data] of entries) z.addFile(name, data);
  return z.toBuffer();
};

const files = {
  en: Buffer.from(toSrt(make(en))),
  zhMT: Buffer.from(toSrt(make(zhS))),
  seasonZip: zipOf([
    ['House.S01E05.chs.srt', Buffer.from(toSrt(make(zhT)))],
    ['House.S01E06.chs.srt', iconv.encode(toSrt(make(zhS, 300, 1500)), 'gbk')],
    ['House.S01E07.chs.srt', Buffer.from(toSrt(make(zhS, 120)))],
  ]),
  subdlZip: zipOf([
    ['Shawshank.1994.BluRay-SPARKS.chs.srt', iconv.encode(toSrt(make(zhS, 300, 2500)), 'gbk')],
    ['Shawshank.1994.BluRay-SPARKS.cht.srt', iconv.encode(toSrt(make(zhT, 300, 2500)), 'big5')],
  ]),
  subdlOtherZip: zipOf([['Shawshank.1994.chs.srt', Buffer.from(toSrt(makeOther(zhS)))]]),
  subdlEnZip: zipOf([['Shawshank.1994.eng.srt', Buffer.from(toSrt(make(en)))]]),
  bilingual: Buffer.from(toSrt(make(zhS.map((z, i) => `${en[i]}\n${z}`), 300, 40000))),
  // In sync with the film, but its English is another title's dialogue.
  bilingualWrong: Buffer.from(toSrt(make(zhS.map((z, i) => `${enOther[i]}\n${z}`)))),
  // A Chinese + English pair for another title, in that title's timing.
  otherPackZh: Buffer.from(toSrt(makeOther(zhS, 320))),
  otherPackEn: Buffer.from(toSrt(makeOther(enOther, 320))),
};

// Switches the scenarios flip, and counters they read.
let assrtMode = 'ok'; // 'ok' | 'none' | 'wrongNames' | 'wrongContent' | 'down'
let withSubdl = true;
let subdlMode = 'ok'; // 'ok' | 'otherTiming' | 'searchFails' | 'quota'
let subdlEnglish = false;
let osEnglish = true;
let country = 'United States';
let osChinese = true;
let deeplMode = 'ok'; // 'ok' | 'usedUp' | 'quota456' | 'down'
let claudeMode = 'ok'; // 'ok' | 'down' | 'busy' (429 while another request is running)
let claudeInFlight = 0;
let ssTraditional = false;
let deeplGate = null;
let deeplAnswer = null; // a scenario can change DeepL's translations (reorder, drop)
let claudeAnswer = null; // a scenario can change Claude's answer lines: (lines, call) => lines
let claudeStop = null; // a scenario can end a chunk answer early: (items) => stop_reason or null
let notesMode = 'ok'; // 'ok' | 'fail': the show notes request (v0.9-M15)
const NOTES = { summary: 'A banker in prison.', register: 'Plain speech.', glossary: [{ en: 'Andy', zh: '安迪' }, { en: 'Red', zh: '瑞德' }] };
const calls = { assrtDetail: 0, subdlEnglish: 0, subdlDownload: 0, deeplTranslate: 0, claude: 0, claudeModels: [], claudeMaxInFlight: 0, claudeNotes: 0, claudeSystems: [], claudeMaxTokens: [], notesPrompts: [], wyzieSearch: [], wyzieDownload: [], subsource: [], zhsub: [] };
let zhsubMode = 'ok'; // 'ok' | 'down' | 'slow'
// OpenSubtitles' episode titles by number (feature_details), or null for none.
let osTitles = null;
let osSeasonPages = null; // [[episode numbers on page 1], [page 2], ...]
let osDialogue = null; // { episode: English lines }: that episode's own English file
const osCalls = { season: 0, episodes: [], dialogue: [] };
const toZh = (line) => zhS[en.indexOf(line)] ?? `译${line}`;

const json = (o, init = {}) => new Response(JSON.stringify(o), { ...init, headers: { 'content-type': 'application/json' } });

// Scenario 5d: a long-running anime filed by absolute episode number.
// OpenSubtitles has episode 1165 as season 1 (or with no season); with
// `underSxE` it also has it as S23E10. SubDL and assrt have nothing.
let onePiece = null; // { underSxE, osQueries: [], assrtQueries: [] }
function onePieceFetch(u, opts) {
  if (u.host === 'v3-cinemeta.strem.io') return json({ meta: { name: 'One Piece', releaseInfo: '1999', country: 'Japan' } });
  if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/subtitles')) {
    const s = u.searchParams.get('season_number');
    const e = u.searchParams.get('episode_number');
    onePiece.osQueries.push(`${s ?? '-'}:${e}`);
    const hit = (e === '1165' && (s === '1' || s == null)) || (onePiece.underSxE && s === '23' && e === '10');
    if (!hit) return json({ data: [] });
    const isEn = u.searchParams.get('languages') === 'en';
    const name = s === '23' ? 'One.Piece.S23E10' : isEn ? 'One.Piece.Episode.1165' : 'One.Piece.S01E1165';
    const file = { file_id: isEn ? 'opEn' : 'opZh', file_name: `${name}.${isEn ? 'en' : 'chs'}.srt` };
    return json({ data: [{ attributes: { subtitle_id: isEn ? 'op1' : 'op2', language: isEn ? 'en' : 'zh-cn', download_count: 100, release: 'One.Piece.1165.1080p.CR.WEB', files: [file] } }] });
  }
  if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/download')) return json({ link: `https://dl.example/onepiece/${JSON.parse(opts.body).file_id}` });
  if (u.host === 'dl.example' && u.pathname.startsWith('/onepiece/')) return new Response(toSrt(make(u.pathname.endsWith('opEn') ? en : zhS)));
  if (u.host === 'api.subdl.com') return json({ status: true, subtitles: [] });
  if (u.host === 'api.assrt.net' && u.pathname.endsWith('/search')) {
    onePiece.assrtQueries.push(u.searchParams.get('q'));
    return json({ status: 0, sub: { subs: [] } });
  }
  return null;
}
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  if (onePiece) {
    const answer = onePieceFetch(u, opts);
    if (answer) return answer;
  }
  if (u.host === 'v3-cinemeta.strem.io') return json({ meta: { name: 'The Shawshank Redemption', releaseInfo: '1994', country } });
  if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/subtitles')) {
    const epParam = u.searchParams.get('episode_number');
    const feature = (n) => (osTitles ? { feature_details: { parent_title: 'House', season_number: 1, episode_number: n, title: osTitles[n] ?? '' } } : {});
    if (u.searchParams.get('type') === 'episode' && epParam == null) {
      // A whole-season search: one English result per episode, on the pages
      // osSeasonPages lists (one page of every title when it is null).
      osCalls.season++;
      if (osCalls.seasonFails > 0) {
        osCalls.seasonFails--;
        return new Response('busy', { status: 503 });
      }
      const pages = osSeasonPages || [Object.keys(osTitles || {}).map(Number)];
      const page = Number(u.searchParams.get('page') || 1);
      const data = (pages[page - 1] || []).map((n) => ({ attributes: { subtitle_id: `s${n}`, language: 'en', files: [{ file_id: 11 }], ...feature(n) } }));
      return json({ total_pages: pages.length, page, data });
    }
    if (epParam != null) osCalls.episodes.push(Number(epParam));
    const isEn = u.searchParams.get('languages') === 'en';
    if (isEn && !osEnglish) return json({ data: [] });
    if (!isEn && !osChinese) return json({ data: [] });
    const dialogue = isEn && epParam != null && osDialogue?.[epParam];
    const attrs = dialogue
      ? { subtitle_id: `d${epParam}`, language: 'en', download_count: 300, release: `Show.S01E${epParam}.WEB`, files: [{ file_id: `d${epParam}`, file_name: `show.e${epParam}.en` }] }
      : isEn
      ? { subtitle_id: '1', language: 'en', download_count: 900, release: 'The.Shawshank.Redemption.1994.1080p.BluRay.x264-SPARKS', files: [{ file_id: 11, file_name: 'shawshank.en' }] }
      : { subtitle_id: '2', language: 'zh-cn', download_count: 5000, machine_translated: true, release: 'Shawshank BluRay-SPARKS', files: [{ file_id: 22, file_name: 'shawshank.zh' }] };
    return json({ data: [{ attributes: { ...attrs, ...(epParam != null ? feature(Number(epParam)) : {}) } }] });
  }
  if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/download')) {
    const id = JSON.parse(opts.body).file_id;
    return json({ link: `https://dl.example/os/${id}` });
  }
  if (u.host === 'dl.example') {
    const d = u.pathname.match(/\/os\/d(\d+)$/);
    if (d) {
      osCalls.dialogue.push(Number(d[1]));
      return new Response(toSrt(make(osDialogue[d[1]])));
    }
    if (u.pathname.endsWith('/11')) return new Response(files.en);
    if (u.pathname.endsWith('/22')) return new Response(files.zhMT);
    if (u.pathname.endsWith('/97')) return new Response(files.bilingualWrong);
    if (u.pathname.endsWith('/96zh')) return new Response(files.otherPackZh);
    if (u.pathname.endsWith('/96en')) return new Response(files.otherPackEn);
    return new Response(files.bilingual);
  }
  if (u.host === 'api.subdl.com' && subdlMode === 'searchFails') return new Response('bad gateway', { status: 502 });
  if (u.host === 'api.subdl.com' && u.searchParams.get('type') === 'tv') {
    // A whole-season pack, plus a single-episode result for another episode.
    if (u.searchParams.get('languages') === 'EN') return json({ status: true, subtitles: [] });
    return json({ status: true, subtitles: [
      { release_name: 'House.S01.Complete.BluRay', name: 'house.s01.zip', language: 'ZH', season: 1, episode: null, full_season: true, url: '/subtitle/80-80.zip' },
      { release_name: 'House.S01E09.chs', name: 'house.s01e09.zip', language: 'ZH', season: 1, episode: 9, episode_from: 9, episode_end: 9, full_season: false, url: '/subtitle/81-81.zip' },
    ] });
  }
  if (u.host === 'dl.subdl.com' && u.pathname.includes('80-80')) return new Response(files.seasonZip);
  if (u.host === 'api.subdl.com') {
    if (subdlEnglish && u.searchParams.get('languages') === 'EN') {
      return json({ status: true, subtitles: [{ sd_id: 9, release_name: 'The.Shawshank.Redemption.1994.BluRay', name: 'SUBDL.shawshank.en.zip', lang: 'english', language: 'EN', url: '/subtitle/9.zip' }] });
    }
    return json({ status: true, subtitles: !withSubdl ? [] : [{ sd_id: 7, release_name: 'The.Shawshank.Redemption.1994.BluRay-SPARKS', name: 'SUBDL.shawshank.zip', lang: 'chinese', language: 'ZH', url: '/subtitle/7.zip' }] });
  }
  if (u.host === 'dl.subdl.com') {
    calls.subdlDownload++;
    if (subdlMode === 'errorPage') return new Response('<html><body>Something went wrong</body></html>');
    if (subdlMode === 'quota') {
      return json({ error: 'api_download_limit_exceeded', message: 'Free daily download limit reached (50/day).', limit: 50, retryAfterSeconds: 7200 }, { status: 429 });
    }
    if (u.pathname.includes('/9.zip')) {
      calls.subdlEnglish++;
      return new Response(files.subdlEnZip);
    }
    return new Response(subdlMode === 'otherTiming' ? files.subdlOtherZip : files.subdlZip);
  }
  if (u.host === 'api.assrt.net' && assrtMode === 'down') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  if (u.host === 'api.assrt.net' && u.pathname.endsWith('/search')) {
    const hit = {
      ok: { id: 99, videoname: 'The.Shawshank.Redemption.1994.WEB-DL', native_name: '肖申克的救赎', lang: { langlist: { langdou: true } } },
      wrongNames: { id: 98, videoname: 'ER.S01.1080p.WEBRip.DDP2.0.x264', native_name: '不知道', lang: { langlist: { langdou: true } } },
      wrongContent: { id: 97, videoname: 'The.Shawshank.Redemption.1994.BluRay', native_name: '不知道', lang: { langlist: { langdou: true } } },
      wrongPack: { id: 96, videoname: 'Beyond.The.Shawshank.Redemption.1994.WEB-DL', native_name: '不知道', lang: { langlist: { langchs: true, langeng: true } } },
    }[assrtMode];
    return json({ status: 0, sub: { subs: hit ? [hit] : [] } });
  }
  if (u.host === 'api.assrt.net' && u.pathname.endsWith('/detail')) {
    calls.assrtDetail++;
    const id = u.searchParams.get('id');
    if (id === '96') {
      return json({ status: 0, sub: { subs: [{ filelist: [
        { f: 'Beyond.chs.srt', url: 'https://dl.example/assrt/96zh' },
        { f: 'Beyond.eng.srt', url: 'https://dl.example/assrt/96en' },
      ] }] } });
    }
    return json({ status: 0, sub: { subs: [{ filelist: [{ f: 'shawshank.chs&eng.srt', url: `https://dl.example/assrt/${id}` }] }] } });
  }
  if (u.host === 'api-free.deepl.com') {
    assert.equal(opts.headers.Authorization, 'DeepL-Auth-Key deepl-test:fx');
    if (deeplMode === 'down') return new Response('unavailable', { status: 503 });
    if (u.pathname === '/v2/usage') return json({ character_count: deeplMode === 'usedUp' ? 499990 : 1000, character_limit: 500000 });
    calls.deeplTranslate++;
    if (deeplGate) await deeplGate; // a scenario can hold the answer back
    if (deeplMode === 'quota456') return json({ message: 'Quota exceeded' }, { status: 456 });
    const body = JSON.parse(opts.body);
    assert.equal(body.target_lang, 'ZH-HANS');
    assert.ok(body.text.length <= 50, 'DeepL takes at most 50 texts per request');
    // Each text carries a numbered tag (tag_handling xml), handed back as is.
    const xmlUn = (t) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    const xmlEsc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    let translations = body.text.map((t) => {
      const tag = t.match(/^<x n="\d+"\/>/)?.[0] ?? '';
      return { detected_source_language: 'EN', text: tag + xmlEsc(toZh(xmlUn(t.slice(tag.length)))) };
    });
    if (deeplAnswer) translations = deeplAnswer(translations);
    return json({ translations });
  }
  if (u.host === 'api.anthropic.com' && u.pathname === '/v1/messages' && JSON.parse(opts.body).output_config?.format?.schema?.properties?.glossary) {
    // The show notes request, once per translation; not counted in calls.claude (chunks).
    calls.claudeNotes++;
    if (claudeMode === 'down') return json({ type: 'error', error: { type: 'invalid_request_error', message: 'credit balance too low' } }, { status: 400 });
    if (notesMode === 'fail') return json({ type: 'error', error: { type: 'invalid_request_error', message: 'notes refused' } }, { status: 400 });
    const body = JSON.parse(opts.body);
    calls.notesPrompts.push(body.messages[0].content);
    return json({ id: 'msg_notes', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: JSON.stringify(NOTES) }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } });
  }
  if (u.host === 'api.anthropic.com' && u.pathname === '/v1/messages') {
    calls.claude++;
    if (claudeMode === 'down') return json({ type: 'error', error: { type: 'invalid_request_error', message: 'credit balance too low' } }, { status: 400 });
    claudeInFlight++;
    calls.claudeMaxInFlight = Math.max(calls.claudeMaxInFlight, claudeInFlight);
    try {
      await new Promise((resolve) => setTimeout(resolve, 30));
      if (claudeMode === 'busy' && claudeInFlight > 1) return json({ type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }, { status: 429, headers: { 'retry-after': '0' } });
    const body = JSON.parse(opts.body);
    calls.claudeModels.push(body.model);
    calls.claudeSystems.push(body.system);
    calls.claudeMaxTokens.push(body.max_tokens);
    assert.equal(body.output_config.format.type, 'json_schema');
    const prompt = body.messages[0].content;
    const items = JSON.parse(prompt.slice(prompt.indexOf('Translate:\n') + 'Translate:\n'.length));
    let lines = items.map((it) => ({ i: it.i, en_start: it.en.split(' ').slice(0, 3).join(' '), zh: toZh(it.en) }));
    if (claudeAnswer) lines = claudeAnswer(lines, calls.claude);
    const stop = claudeStop?.(items) ?? 'end_turn';
    const text = stop === 'end_turn' ? JSON.stringify({ lines }) : JSON.stringify({ lines }).slice(0, 40);
    return json({ id: 'msg_test', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text }], stop_reason: stop, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } });
    } finally {
      claudeInFlight--;
    }
  }
  if (u.host === 'wyzie.mock' && u.pathname === '/search') {
    calls.wyzieSearch.push(`${u.searchParams.get('language')}/${u.searchParams.get('source')}`);
    if (u.searchParams.get('language') !== 'zh') return json({ code: 404, message: 'No subtitles found' }, { status: 404 });
    return json([
      { id: 'ai-zh', url: 'https://wyzie.mock/ai', language: 'zh', ai: true, source: 'charlie' },
      { id: '1958483388', url: 'https://wyzie.mock/c/1/id/1958483388?format=srt', language: 'zh', release: 'Shawshank.1994.BluRay.720p', fileName: 'Shawshank.chs.srt', downloadCount: 6139, source: 'charlie', format: 'srt' },
    ]);
  }
  if (u.host === 'wyzie.mock') {
    calls.wyzieDownload.push(u.pathname);
    const advert = "1\n00:00:00,000 --> 00:00:06,000\nYou're on the free plan. Unlock every source, AI translation & ad-free subs → sub.wyzie.io\n\n";
    return new Response(advert + toSrt(make(zhS, 300, 1200)));
  }
  if (u.host === 'subsource.mock') {
    calls.subsource.push(`${opts.headers?.['X-API-Key']} ${u.pathname}${u.searchParams.get('language') ? ` ${u.searchParams.get('language')}` : ''}`);
    if (u.pathname.endsWith('/movies/search')) return json({ success: true, data: [{ movieId: 5, imdbId: u.searchParams.get('imdb'), season: null, type: 'movie' }, { movieId: 6, imdbId: 'tt9999999', season: null }] });
    if (u.pathname.endsWith('/subtitles') && u.searchParams.get('language') === 'chinese_bg_code') {
      return json({ success: true, data: [{ subtitleId: 77, movieId: 5, language: 'chinese_bg_code', releaseInfo: ['Shawshank.1994.BluRay.chs'], downloads: 5, productionType: 'translated' }] });
    }
    if (u.pathname.endsWith('/subtitles')) return json({ success: true, data: [] });
    if (u.pathname.endsWith('/subtitles/77/download')) {
      const lines = ssTraditional ? zhT : zhS;
      return new Response(zipOf([['Shawshank.1994.BluRay.chs.srt', Buffer.from(toSrt(make(lines, 300, 1800)))]]));
    }
  }
  if (u.host === 'zhsub.mock:7000') {
    calls.zhsub.push(decodeURIComponent(u.pathname));
    if (zhsubMode === 'down') return new Response('Internal Server Error', { status: 500 });
    if (zhsubMode === 'slow') await new Promise((res) => setTimeout(res, 3000));
    if (zhsubMode === 'slowHttp') {
      // Slower than the shared HTTP limit, within the add-on's own limits;
      // aborts like a real fetch when the caller's time limit runs out.
      await new Promise((res, rej) => {
        const t = setTimeout(res, 400);
        opts.signal?.addEventListener('abort', () => { clearTimeout(t); rej(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
      });
    }
    if (u.pathname.startsWith('/subtitles/dl/')) return new Response(toSrt(make(zhS, 300, 2200)));
    // Its `url` is built from the Host header it saw (a public name here);
    // `path` is the same file on the address we asked.
    const entry = (id, label, file) => ({
      id, url: `https://zhsub.public.example/subtitles/dl/zimuku/${id}/0/${file}`, lang: 'chi', label,
      subtitleFileName: file, movieReleaseName: file.replace(/\.srt$/, ''), SubFormat: 'srt', path: `/subtitles/dl/zimuku/${id}/0/${file}`,
    });
    return json({ subtitles: [
      entry('zimuku_123_0', 'The Shawshank Redemption · 1994 · BluRay · 1080p · [Chs Zimuku]', 'The.Shawshank.Redemption.1994.BluRay.1080p.[Chs.Zimuku].srt'),
      { id: 'other_lang', url: 'https://zhsub.public.example/x.srt', lang: 'eng', label: 'not Chinese' },
    ] });
  }
  throw new Error(`unexpected fetch ${url}`);
};

const { run } = await import('../src/pipeline.js');
const release = 'The.Shawshank.Redemption.1994.1080p.BluRay.x264-SPARKS.mkv';
const quiet = () => {};
let out;

console.log('### Scenario 1: a bilingual file exists (40 s late)');
let r = await run({ imdbId: 'tt0111161', release });
assert.equal(r.mode, 'bilingual');
assert.equal(r.chosen.provider, 'assrt');
assert.equal(r.chosen.alignment.timing.kind, 'offset');
assert.ok(r.srt.includes('你好，我们走吧。\nHello, let us go.'), 'bilingual normalised to zh-first');
assert.ok(r.srt.startsWith('1\n00:00:05,000 --> '), `bilingual re-timed: ${r.srt.slice(0, 40)}`);

console.log('\n### Scenario 2: no bilingual file → merge');
await qualityCase('timing-offset', async () => {
  assrtMode = 'none';
  r = await run({ imdbId: 'tt0111161', release });
  assert.equal(r.mode, 'merged');
  assert.match(r.chosen.id, /chs\.srt$/);
  assert.ok(Math.abs(r.chosen.alignment.medianShiftMs + 2500) <= 150);
  assert.ok(r.srt.startsWith('1\n00:00:05,000 --> '), r.srt.slice(0, 80));
  assert.ok(r.srt.includes('你好，我们走吧。\nHello, let us go.'));
  assert.ok(!r.candidates.some((c) => c.id === 'opensubtitles:2'), 'MT sub not downloaded while human Chinese exists');
});

console.log('\n### Scenario 3: English film, no human Chinese → AI Chinese fallback');
withSubdl = false;
r = await run({ imdbId: 'tt0111161', release });
assert.equal(r.mode, 'merged');
assert.equal(r.chosen.id, 'opensubtitles:2');
assert.ok(r.chosen.ai);

console.log('\n### Scenario 4: Chinese film → AI Chinese is never used');
country = 'Hong Kong, China';
await assert.rejects(run({ imdbId: 'tt0111161', release }), /no usable Chinese/);

console.log('\n### Scenario 5: TV episode, Chinese only in a whole-season pack');
country = 'United States';
withSubdl = true;
r = await run({ imdbId: 'tt0412142', season: 1, episode: 6 });
assert.equal(r.mode, 'merged');
assert.match(r.chosen.id, /House\.S01E06\.chs\.srt$/, r.chosen.id);
assert.ok(!r.candidates.some((c) => /S01E0[57]/.test(c.id)), 'other episodes from the pack are not used');
assert.ok(Math.abs(r.chosen.alignment.medianShiftMs + 1500) <= 150);
assert.ok(r.srt.includes('你好，我们走吧。\nHello, let us go.'));

console.log('\n### Scenario 5b: the episode title in the release name decides the episode');
// The subdl season pack has Chinese for S01E05, E06 and E07.
osTitles = { 5: 'Occam\'s Razor', 6: 'House: Paternity', 7: 'Fidelity' };
// OpenSubtitles' 5 is another episode; the title is its 6.
await qualityCase('wrong-episode', async () => {
  out = [];
  osCalls.season = 0;
  osCalls.episodes = [];
  r = await run({ imdbId: 'tt0412142', season: 1, episode: 5, release: 'House.S01E05.Paternity.1080p.AMZN.WEB-DL.DDP5.1.H.264-GRP', log: (l) => out.push(l) });
  assert.match(r.chosen.id, /House\.S01E06\.chs\.srt$/, r.chosen.id);
  assert.equal(osCalls.season, 1, 'one season search');
  assert.ok(osCalls.episodes.includes(6), 'the providers are searched again with the title\'s number');
  assert.ok(out.includes('episode title "paternity": S01E05 is "Occam\'s Razor", using S01E06'), out.filter((l) => /episode title/.test(l)).join('\n'));
});
// OpenSubtitles fails on the season's list (and on http.js's own second try):
// it is asked for again, or this play would get no subtitle.
osCalls.seasonFails = 2;
out = [];
r = await run({ imdbId: 'tt0412142', season: 1, episode: 5, release: 'House.S01E05.Paternity.1080p.AMZN.WEB-DL.DDP5.1.H.264-GRP', log: (l) => out.push(l) });
assert.match(r.chosen.id, /House\.S01E06\.chs\.srt$/, r.chosen.id);
assert.ok(out.some((l) => /season search failed/.test(l)));
// The title matches the number asked for: nothing changes, no season search.
osCalls.season = 0;
r = await run({ imdbId: 'tt0412142', season: 1, episode: 5, release: 'House.S01E05.Occams.Razor.1080p.WEB-DL', log: quiet });
assert.match(r.chosen.id, /House\.S01E05\.chs\.srt$/, r.chosen.id);
assert.equal(osCalls.season, 0);
// Nowhere in the season: no subtitle, and no machine translation either
// (here no Chinese exists, so the English would otherwise be translated).
osChinese = false;
withSubdl = false;
const { config: cfg } = await import('../src/config.js');
const deeplKey = cfg.translate.deeplKey;
cfg.translate.deeplKey = 'deepl-test:fx';
const deeplBefore = calls.deeplTranslate;
out = [];
await assert.rejects(
  run({ imdbId: 'tt0412142', season: 1, episode: 5, release: 'House.S01E05.Freddys.Steak.House.1080p.DSNP.WEB-DL', log: (l) => out.push(l), onTranslate: () => assert.fail('no translation') }),
  (e) => e.code === 'NO_SUBTITLES' && e.transient === false,
);
assert.ok(out.includes('episode title "freddys steak house" not found in season 1'));
assert.equal(calls.deeplTranslate, deeplBefore, 'the translator is not called');
osChinese = true;
withSubdl = true;
// OpenSubtitles has no title for the number (or only the show's name): today's choice.
for (const unknown of ['', 'House']) {
  osTitles = { 5: unknown, 6: 'Paternity' };
  osCalls.season = 0;
  r = await run({ imdbId: 'tt0412142', season: 1, episode: 5, release: 'House.S01E05.Paternity.1080p.WEB-DL', log: quiet });
  assert.match(r.chosen.id, /House\.S01E05\.chs\.srt$/, `title "${unknown}" is unknown: ${r.chosen.id}`);
  assert.equal(osCalls.season, 0);
}
// No title in the release name: today's choice, even when the numbers' titles differ.
osTitles = { 5: 'Occam\'s Razor', 6: 'Paternity' };
osCalls.season = 0;
r = await run({ imdbId: 'tt0412142', season: 1, episode: 5, release: 'House.S01E05.1080p.WEB-DL.DDP5.1.H.264-GRP', log: quiet });
assert.match(r.chosen.id, /House\.S01E05\.chs\.srt$/, r.chosen.id);
assert.equal(osCalls.season, 0);
osTitles = null;

console.log('\n### Scenario 5c: an episode OpenSubtitles has no title for, found by its dialogue');
const freddy = 'Kitchen.Nightmares.US.S01E01.Freddys.Steak.House.1080p.DSNP.WEB-DL.DDP5.1.H.264-RAWR';
const dialogueLog = () => out.filter((l) => /episode title|dialogue/.test(l)).join('\n');
// The season search has more than one page: the title is only on page 2.
osTitles = { 1: 'Road to Super Bowl LIX', 2: 'Iberville', 3: 'Freddy\'s Steak House' };
osSeasonPages = [[1, 2], [3]];
out = [];
osCalls.season = 0;
osCalls.episodes = [];
r = await run({ imdbId: 'tt0412142', season: 1, episode: 1, release: freddy, log: (l) => out.push(l) });
assert.equal(osCalls.season, 2, 'both pages are read');
assert.ok(out.includes('episode title "freddys steak house": S01E01 is "Road to Super Bowl LIX", using S01E03'), dialogueLog());
assert.ok(osCalls.episodes.includes(3));
// Untitled 3 and missing 4 (not in the results, below the last number seen):
// 3's dialogue names Freddy's; "steak" is in both, so it tells nothing apart.
osTitles = { 1: 'Road to Super Bowl LIX', 2: 'Iberville', 3: '', 5: 'Verdict' };
osSeasonPages = null;
const withFreddy = [...en, 'Welcome to Freddy\'s Steak House.', 'Freddy, the steak is raw!'];
const withoutFreddy = [...en, 'This steak is raw.'];
osDialogue = { 3: withFreddy, 4: withoutFreddy };
out = [];
osCalls.episodes = [];
osCalls.dialogue = [];
r = await run({ imdbId: 'tt0412142', season: 1, episode: 1, release: freddy, log: (l) => out.push(l), onTranslate: () => assert.fail('no translation') });
assert.ok(out.includes('episode title "freddys steak house": found by dialogue in S01E03'), dialogueLog());
assert.deepEqual(osCalls.dialogue.slice(0, 2).sort(), [3, 4], 'one English file each for 3 and 4');
assert.ok(osCalls.episodes.includes(3) && osCalls.episodes.includes(4));
assert.ok(r.srt.includes('Hello, let us go.'));
// Two episodes name Freddy's alike: no subtitle, and no translation.
osDialogue = { 3: withFreddy, 4: withFreddy };
osChinese = false;
withSubdl = false;
out = [];
osCalls.dialogue = [];
const deeplBefore2 = calls.deeplTranslate;
await assert.rejects(
  run({ imdbId: 'tt0412142', season: 1, episode: 1, release: freddy, log: (l) => out.push(l), onTranslate: () => assert.fail('no translation') }),
  (e) => e.code === 'NO_SUBTITLES',
);
assert.deepEqual([...osCalls.dialogue].sort(), [3, 4], 'both were checked');
assert.ok(out.includes('episode title "freddys steak house" not found in season 1'), dialogueLog());
assert.equal(calls.deeplTranslate, deeplBefore2, 'the translator is not called');
// Many untitled episodes: at most 3 downloads, nearest to the number asked for.
osTitles = { 1: 'Road to Super Bowl LIX', 2: '', 3: '', 4: '', 5: '', 6: '', 7: '' };
osDialogue = Object.fromEntries([2, 3, 4, 5, 6, 7].map((n) => [n, withoutFreddy]));
out = [];
osCalls.dialogue = [];
await assert.rejects(
  run({ imdbId: 'tt0412142', season: 1, episode: 1, release: freddy, log: (l) => out.push(l), onTranslate: () => assert.fail('no translation') }),
  (e) => e.code === 'NO_SUBTITLES',
);
assert.deepEqual([...osCalls.dialogue].sort(), [2, 3, 4], dialogueLog());
assert.equal(calls.deeplTranslate, deeplBefore2, 'the translator is not called');
osChinese = true;
withSubdl = true;
osTitles = null;
osDialogue = null;
cfg.translate.deeplKey = deeplKey;

console.log('\n### Scenario 5d: long-running anime: nothing under S23E10, found as absolute episode 1165');
{
  const onePieceRelease = 'One.Piece.S23E10.Episode.1165.1080p.CR.WEB-DL.DDP2.0.H.264-Kitsune';
  onePiece = { underSxE: false, osQueries: [], assrtQueries: [] };
  out = [];
  r = await run({ imdbId: 'tt0388629', season: 23, episode: 10, release: onePieceRelease, log: (l) => out.push(l) });
  assert.ok(out.includes('absolute episode 1165: retrying'), out.join('\n'));
  assert.ok(onePiece.osQueries.includes('1:1165'), `OpenSubtitles asked for season 1 episode 1165: ${onePiece.osQueries}`);
  assert.ok(onePiece.osQueries.includes('-:1165'), `and for episode 1165 with no season: ${onePiece.osQueries}`);
  assert.ok(onePiece.assrtQueries.includes('One Piece 1165'), `assrt asked by title + number: ${onePiece.assrtQueries}`);
  assert.equal(r.mode, 'merged');
  assert.equal(r.chosen.id, 'opensubtitles:op2', 'the season-1-named Chinese file is kept as this episode');
  assert.ok(r.srt.includes('你好，我们走吧。\nHello, let us go.'));

  // Results under S23E10: no retry.
  onePiece = { underSxE: true, osQueries: [], assrtQueries: [] };
  out = [];
  r = await run({ imdbId: 'tt0388629', season: 23, episode: 10, release: onePieceRelease, log: (l) => out.push(l) });
  assert.ok(!out.some((l) => l.startsWith('absolute episode')), 'no retry when the first search found results');
  assert.ok(!onePiece.osQueries.some((q) => q.endsWith(':1165')), `no absolute search: ${onePiece.osQueries}`);
  assert.equal(r.mode, 'merged');
  onePiece = null;
}

console.log('\n### Scenario 6: assrt hits named for another title are not downloaded');
assrtMode = 'wrongNames';
calls.assrtDetail = 0;
r = await run({ imdbId: 'tt0111161', release, log: quiet });
assert.equal(calls.assrtDetail, 0);
assert.equal(r.chosen.provider, 'subdl');

console.log('\n### Scenario 7: a bilingual file with another title\'s dialogue is rejected');
assrtMode = 'wrongContent';
r = await run({ imdbId: 'tt0111161', release, log: quiet });
assert.ok(r.candidates.some((c) => c.id === 'assrt:97' && c.lang === 'bilingual'), 'the file was downloaded and looked bilingual');
assert.equal(r.mode, 'merged', 'it must not win on its bilingual bonus');
assert.equal(r.chosen.provider, 'subdl');

console.log('\n### Scenario 7b: English found by name for another title never becomes the timing reference');
// No release name (as from Nuvio), and the other title's English has the most
// cues: without the check it would be picked as the reference.
assrtMode = 'wrongPack';
r = await run({ imdbId: 'tt0111161', log: quiet });
assert.ok(r.candidates.some((c) => c.id === 'assrt:96#Beyond.eng.srt' && c.lang === 'en'), 'the other title\'s English was downloaded');
assert.equal(r.reference.provider, 'opensubtitles');
assert.equal(r.chosen.provider, 'subdl');
assert.ok(r.srt.includes('你好，我们走吧。\nHello, let us go.'));

console.log('\n### Scenario 8: the only Chinese file cannot be matched to the English timing → nothing is served');
assrtMode = 'none';
subdlMode = 'otherTiming';
await assert.rejects(run({ imdbId: 'tt0111161', release, log: quiet }), (e) => e.code === 'NO_SUBTITLES' && e.transient === false);
subdlMode = 'ok';

console.log('\n### Scenario 9: "nothing exists" is remembered for hours, a temporary failure for minutes');
const { ensure, status, jobKey, refreshIfStale } = await import('../src/jobs.js');
const { readRecords } = await import('../src/report.js');
country = 'Hong Kong, China';
withSubdl = false;
let res = await ensure({ imdbId: 'tt0000009', season: null, episode: null }, null, quiet);
assert.equal(res.ok, false);
assert.ok(res.retryInMs > 5 * 3600 * 1000, `clean failure: ${res.retryInMs}`);
subdlMode = 'searchFails';
const flaky = { imdbId: 'tt0000010', season: null, episode: null };
res = await ensure(flaky, null, quiet);
assert.equal(res.ok, false);
assert.ok(res.retryInMs <= 10 * 60 * 1000, `temporary failure: ${res.retryInMs}`);
const st = await status(jobKey(flaky, null));
assert.equal(st.state, 'failed');
assert.ok(st.retryInMs <= 10 * 60 * 1000);
subdlMode = 'ok';

console.log('\n### Scenario 10: SubDL English is fetched only when OpenSubtitles has none');
country = 'United States';
withSubdl = true;
subdlEnglish = true;
calls.subdlEnglish = 0;
r = await run({ imdbId: 'tt0111161', release, log: quiet });
assert.equal(calls.subdlEnglish, 0, 'OpenSubtitles had English');
assert.equal(r.reference.provider, 'opensubtitles');
osEnglish = false;
r = await run({ imdbId: 'tt0111161', release, log: quiet });
assert.equal(calls.subdlEnglish, 1, 'no English on OpenSubtitles');
assert.equal(r.reference.provider, 'subdl');
osEnglish = true;
subdlEnglish = false;

console.log('\n### Scenario 11: an old saved subtitle is rebuilt in the background');
const saved = { imdbId: 'tt0000011', season: null, episode: null };
res = await ensure(saved, null, quiet);
assert.equal(res.ok, true);
assert.equal(await refreshIfStale(saved, null, quiet), false, 'a fresh result is left alone');
const metaFile = path.join(process.env.RESULTS_DIR, `${jobKey(saved, null)}.meta.json`);
writeFileSync(metaFile, JSON.stringify({ at: Date.now() - 8 * 24 * 3600 * 1000, degraded: false }));
assert.equal(await refreshIfStale(saved, null, quiet), true, 'an 8-day-old result is rebuilt');
assert.ok(Date.now() - JSON.parse(readFileSync(metaFile, 'utf8')).at < 60000);
assert.ok(readFileSync(res.file, 'utf8').includes('你好，我们走吧。'));

console.log('\n### Scenario 11c: a rebuild never replaces a saved subtitle with a worse one');
{
  const { config: cfg11 } = await import('../src/config.js');
  const keyBefore = cfg11.translate.deeplKey;
  const metaOf = (video) => path.join(process.env.RESULTS_DIR, `${jobKey(video, null)}.meta.json`);
  const readMeta = (video) => JSON.parse(readFileSync(metaOf(video), 'utf8'));
  const age = (video, meta = readMeta(video)) => writeFileSync(metaOf(video), JSON.stringify({ ...meta, at: Date.now() - 8 * 24 * 3600 * 1000 }));
  const noChinese = (yes) => {
    osChinese = !yes;
    withSubdl = !yes;
  };
  const human = readFileSync(res.file, 'utf8');
  const lines = [];
  const logged = (l) => lines.push(l);
  const keeps = async (why) => {
    lines.length = 0;
    utimesSync(res.file, 1000, 1000);
    assert.equal(await refreshIfStale(saved, null, logged), false, why);
    assert.ok(Date.now() - statSync(res.file).mtimeMs < 60000, 'a kept file that is still played does not look unused');
    assert.equal(readFileSync(res.file, 'utf8'), human, why);
    assert.equal(lines.filter((l) => /keeping the saved subtitle/.test(l)).length, 1, lines.join('\n'));
    const meta = readMeta(saved);
    assert.deepEqual([meta.degraded, meta.mode, meta.clean], [true, 'merged', true], why);
    assert.ok(Date.now() - meta.at < 60000);
  };
  cfg11.translate.deeplKey = 'deepl-test:fx';
  const translations = calls.deeplTranslate;
  noChinese(true);
  age(saved);
  const records = (await readRecords()).length;
  await keeps('a human subtitle is not replaced by a translation');
  assert.equal(calls.deeplTranslate, translations, 'no translation call');
  assert.equal((await readRecords()).length, records, 'a would-translate rebuild is not recorded');
  noChinese(false);

  subdlMode = 'searchFails';
  age(saved);
  await keeps('a clean result is kept when the rebuild is degraded');
  age(saved);
  await keeps('and kept again the next time');
  age(saved, { degraded: false });
  lines.length = 0;
  assert.equal(await refreshIfStale(saved, null, quiet), false, 'old meta: a clean result is kept too');
  assert.equal(readFileSync(res.file, 'utf8'), human);
  subdlMode = 'ok';

  osEnglish = false;
  age(saved, { degraded: false, mode: 'merged' });
  await keeps('a merged result is not replaced by a Chinese-only one');
  osEnglish = true;

  // The failure path keeps what is known about the saved subtitle.
  cfg11.translate.deeplKey = '';
  noChinese(true);
  age(saved);
  utimesSync(res.file, 1000, 1000);
  assert.equal(await refreshIfStale(saved, null, quiet), false);
  assert.ok(Date.now() - statSync(res.file).mtimeMs < 60000, 'also after a failed rebuild');
  assert.deepEqual([readMeta(saved).mode, readMeta(saved).clean], ['merged', true]);
  noChinese(false);

  age(saved, { degraded: false });
  assert.equal(await refreshIfStale(saved, null, quiet), true, 'old meta without a mode is rebuilt');
  assert.equal(readMeta(saved).mode, 'merged');

  cfg11.translate.deeplKey = 'deepl-test:fx';
  const mt = { imdbId: 'tt0000012', season: null, episode: null };
  noChinese(true);
  const first = await ensure(mt, null, quiet);
  assert.equal(readMeta(mt).mode, 'translated');
  const before = calls.deeplTranslate;
  age(mt);
  assert.equal(await refreshIfStale(mt, null, quiet), false, 'a saved translation stays');
  assert.equal(calls.deeplTranslate, before, 'and is not translated again');
  noChinese(false);
  age(mt);
  assert.equal(await refreshIfStale(mt, null, quiet), true, 'a human subtitle replaces a translation');
  assert.equal(readMeta(mt).mode, 'merged');
  assert.ok(!readFileSync(first.file, 'utf8').includes('机器翻译'));
  cfg11.translate.deeplKey = keyBefore;
}

console.log('\n### Scenario 11b: an error page sent instead of a subtitle counts as a failed download');
subdlMode = 'errorPage';
out = [];
r = await run({ imdbId: 'tt0111161', release, log: (l) => out.push(l) });
assert.match(out.join('\n'), /download failed subdl:7: the download is not a subtitle file/);
assert.equal(r.degraded, true);
assert.equal(r.chosen.id, 'opensubtitles:2', 'falls back to what is left');
subdlMode = 'ok';

console.log('\n### Scenario 12: a provider is skipped only after two failures in a row');
assrtMode = 'down';
const logsOf = async () => {
  const lines = [];
  await run({ imdbId: 'tt0111161', release, log: (l) => lines.push(l) });
  return lines.join('\n');
};
out = await logsOf();
assert.match(out, /\[assrt\] search failed: api\.assrt\.net: ECONNREFUSED/);
out = await logsOf();
assert.match(out, /\[assrt\] search failed: api\.assrt\.net: ECONNREFUSED/, 'one failure must not disable it');
out = await logsOf();
assert.match(out, /\[assrt\] search failed: skipped: unreachable recently/);
// The first pause is 2 minutes; still down after it, 15.
{
  const now = Date.now;
  let ahead = 0;
  Date.now = () => now() + ahead * 60 * 1000;
  try {
    ahead = 2.1;
    assert.match(await logsOf(), /\[assrt\] search failed: api\.assrt\.net: ECONNREFUSED/, 'asked again after 2 minutes');
    ahead = 14;
    assert.match(await logsOf(), /\[assrt\] search failed: skipped: unreachable recently/, 'then left alone for longer');
    ahead = 18;
    assrtMode = 'ok';
    assert.match(await logsOf(), /\[assrt\] \d+ results/, 'and asked again after that');
    // Two searches at the same time that both fail count once.
    assrtMode = 'down';
    await Promise.all([logsOf(), logsOf()]);
    assert.match(await logsOf(), /\[assrt\] search failed: api\.assrt\.net: ECONNREFUSED/, 'two at once are one failure');
    assert.match(await logsOf(), /\[assrt\] search failed: skipped: unreachable recently/);
  } finally {
    Date.now = now;
  }
}

console.log('\n### Scenario 13: SubDL\'s daily limit stops further download attempts');
subdlMode = 'quota';
calls.subdlDownload = 0;
r = await run({ imdbId: 'tt0111161', release, log: quiet });
assert.equal(r.degraded, true, 'a result built without SubDL is marked for an early rebuild');
const firstRun = calls.subdlDownload;
assert.ok(firstRun >= 1);
r = await run({ imdbId: 'tt0111161', release, log: quiet });
assert.equal(calls.subdlDownload, firstRun, 'no further requests once the limit was reported');

console.log('\n### Scenario 14: no Chinese subtitle anywhere and no translation key → nothing is served');
const { config } = await import('../src/config.js');
osChinese = false;
withSubdl = false;
assrtMode = 'none';
await assert.rejects(run({ imdbId: 'tt0111161', release, log: quiet }), { code: 'NO_SUBTITLES' });

console.log('\n### Scenario 15: no Chinese subtitle anywhere → DeepL translates the English');
config.translate.deeplKey = 'deepl-test:fx';
config.translate.anthropicKey = 'claude-test';
let announced = 0;
r = await run({ imdbId: 'tt0111161', release, log: quiet, onTranslate: () => announced++ });
assert.equal(announced, 1, 'the caller is told when a translation starts');
assert.equal(r.mode, 'translated');
assert.match(r.chosen.ai, /DeepL/);
assert.equal(r.chosen.provider, 'opensubtitles', 'translated from the English found by IMDb id');
assert.ok(r.srt.includes('这个地方真的很安静。\nThis place is really quiet.'), 'Chinese line above the English line');
assert.match(r.srt, /^1\n00:00:00,000 --> 00:00:02,500\n【机器翻译】\n/, 'says once that it is machine-translated');
assert.equal(r.degraded, true, 'rebuilt early, so a human Chinese subtitle replaces it when one appears');
assert.equal(calls.claude, 0, 'Claude is not used while DeepL works');

console.log('\n### Scenario 15b: a job says it is translating while it translates, and not after');
{
  const { ensure: ensureJob, jobKey: keyOf, isTranslating } = await import('../src/jobs.js');
  const video = { imdbId: 'tt0000015', season: null, episode: null };
  assert.equal(isTranslating(keyOf(video, null)), false);
  let release_ = () => {};
  deeplGate = new Promise((res) => (release_ = res));
  const job = ensureJob(video, null, quiet);
  const before = calls.deeplTranslate;
  while (calls.deeplTranslate === before) await new Promise((res) => setImmediate(res)); // DeepL is being asked
  assert.equal(isTranslating(keyOf(video, null)), true, 'translating is reported while the job runs');
  release_();
  deeplGate = null;
  assert.equal((await job).ok, true);
  assert.equal(isTranslating(keyOf(video, null)), false, 'cleared when the job is done');
}

console.log('\n### Scenario 16: DeepL allowance used up → Claude Haiku translates instead');
deeplMode = 'usedUp';
calls.deeplTranslate = 0;
r = await run({ imdbId: 'tt0111161', release, log: quiet });
assert.equal(r.mode, 'translated');
assert.match(r.chosen.ai, /claude-haiku-5-5/);
assert.equal(calls.deeplTranslate, 0, 'no DeepL translation started that could not finish');
assert.ok(calls.claude >= 3, '300 lines go in several requests');
assert.ok(calls.claudeModels.every((m) => m === 'claude-haiku-5-5'));
assert.ok(r.srt.includes('希望是一件好事。\nHope is a good thing.'));

console.log('\n### Scenario 17: DeepL answers "quota exceeded" mid-way → Claude Haiku takes over');
deeplMode = 'quota456';
calls.claude = 0;
r = await run({ imdbId: 'tt0111161', release, log: quiet });
assert.match(r.chosen.ai, /claude-haiku-5-5/);
assert.ok(calls.claude >= 1);

console.log('\n### Scenario 17b: translation chunks run in parallel, at most eight at once');
deeplMode = 'usedUp';
calls.claudeMaxInFlight = 0;
r = await run({ imdbId: 'tt0111161', release, log: quiet });
assert.equal(r.mode, 'translated');
assert.ok(calls.claudeMaxInFlight >= 2 && calls.claudeMaxInFlight <= 8, `in flight: ${calls.claudeMaxInFlight}`);
assert.ok(r.srt.includes('希望是一件好事。\nHope is a good thing.'));

console.log('\n### Scenario 17c: told to slow down (429), the refused chunks are redone one at a time');
claudeMode = 'busy';
r = await run({ imdbId: 'tt0111161', release, log: quiet });
assert.equal(r.mode, 'translated');
assert.ok(r.srt.includes('希望是一件好事。\nHope is a good thing.'), 'every line still translated');
claudeMode = 'ok';

console.log('\n### Scenario M13: over the monthly translation limit → nothing translated, ends as "no Chinese", saying why');
{
  const saved = { deepl: config.translate.deeplKey, claude: config.translate.anthropicKey, limit: config.translate.monthlyLimitUsd, mode: deeplMode };
  config.translate.deeplKey = 'deepl-test:fx';
  config.translate.anthropicKey = 'claude-test';
  config.translate.monthlyLimitUsd = 0.000001; // any translation passes it
  deeplMode = 'ok';
  const before = { deepl: calls.deeplTranslate, claude: calls.claude };
  const out = [];
  await assert.rejects(run({ imdbId: 'tt0111161', release, log: (l) => out.push(l) }), (e) => {
    assert.equal(e.code, 'NO_SUBTITLES');
    assert.match(e.message, /monthly translation limit reached/);
    return true;
  });
  assert.equal(calls.deeplTranslate, before.deepl, 'DeepL is not asked');
  assert.equal(calls.claude, before.claude, 'Claude is not asked');
  assert.ok(out.some((l) => /not translated: monthly translation limit reached/.test(l)), 'it is logged');
  Object.assign(config.translate, { deeplKey: saved.deepl, anthropicKey: saved.claude, monthlyLimitUsd: saved.limit });
  deeplMode = saved.mode;
}

console.log('\n### Scenario 17d: translated lines always belong to their own cue');
{
  const { translateCues } = await import('../src/translate.js');
  // 1,200 different lines (ten chunks), each sentence running over two cues,
  // as dialogue does (Hell's Kitchen S21E01, where the drift was seen).
  const enLines = Array.from({ length: 1200 }, (_, k) =>
    k % 2 ? `ends with words number ${k}.` : `Sentence ${k} starts here and`);
  const reference = { cues: enLines.map((text) => ({ text })), hash: 'm11' };
  const right = enLines.map((l) => toZh(l));
  const saved = { deepl: config.translate.deeplKey, claude: config.translate.anthropicKey };
  config.translate.anthropicKey = 'claude-test';
  const touches = (lines, i) => lines.some((l) => l.i === i);
  // The seen pattern: numbers in order, en_start right, but the Chinese runs
  // further ahead through the request (sentences merged and split again), and
  // the last numbers come back empty because the lines ran out.
  const driftAhead = (lines) => {
    const n = lines.length;
    return lines
      .map((l, k) => ({ ...l, zh: lines[k + Math.floor((3 * k) / n)]?.zh }))
      .filter((l) => l.zh !== undefined);
  };
  // Skips three numbers, then answers each later line with the line before it.
  const skipAndShift = (lines) => {
    const s = lines[Math.floor(lines.length / 3)].i;
    return lines
      .filter((l) => l.i < s || l.i > s + 2)
      .map((l) => (l.i <= s + 2 ? l : { ...l, en_start: lines.find((x) => x.i === l.i - 1).en_start, zh: lines.find((x) => x.i === l.i - 1).zh }));
  };
  const rightOrEmpty = (got) => got.forEach((zh, k) => assert.ok(zh === right[k] || zh === '', `line ${k} holds another line: ${zh}`));
  const run_ = async (hash) => {
    const logs = [];
    const before = calls.claude;
    const t = await translateCues({ ...reference, hash }, { log: (l) => logs.push(l) });
    return { t, logs, asked: calls.claude - before };
  };
  config.translate.deeplKey = '';

  // a correct answer is used as it is: one request per chunk, nothing retried
  let { t, logs, asked } = await run_('m11-ok');
  assert.deepEqual(t.lines, right, 'a correct answer is unchanged');
  assert.equal(asked, 10, '1,200 lines in ten chunks, none asked again');
  assert.ok(!logs.some((l) => /asking/.test(l)), logs.join('\n'));

  // drift ahead with an empty end, in full chunks only: asked again, then the
  // halves come back right, so every line is right
  claudeAnswer = (lines) => (lines.length === 120 && touches(lines, 200) ? driftAhead(lines) : lines);
  ({ t, logs, asked } = await run_('m11-drift'));
  claudeAnswer = null;
  assert.deepEqual(t.lines, right, 'every line its own after the halves');
  assert.equal(asked, 10 + 1 + 2, 'asked again once, then in two halves');
  assert.ok(logs.some((l) => /lines 121-240: 2 line\(s\) left out, from line 239; asking again/.test(l)), logs.join('\n'));
  assert.ok(logs.some((l) => /lines 121-240: .* again; asking in halves/.test(l)), logs.join('\n'));

  // drift ahead every time, halves too: the half that drifts is left empty,
  // no line ever holds another line's Chinese
  await qualityCase('missing-chinese', async () => {
    claudeAnswer = (lines) => (touches(lines, 200) ? driftAhead(lines) : lines);
    ({ t, logs, asked } = await run_('m11-drift-always'));
    claudeAnswer = null;
    rightOrEmpty(t.lines);
    assert.deepEqual(t.lines.slice(0, 180), right.slice(0, 180));
    assert.ok(t.lines.slice(180, 240).every((zh) => zh === ''), 'the half that drifts has no Chinese');
    assert.deepEqual(t.lines.slice(240), right.slice(240));
    assert.ok(logs.some((l) => /lines 181-240: .*left out.*its 60 line\(s\) left without Chinese/.test(l)), logs.join('\n'));
  });

  // skipped numbers, then every later line one off, every time: right or empty
  claudeAnswer = (lines) => (touches(lines, 200) ? skipAndShift(lines) : lines);
  ({ t, logs } = await run_('m11-skip'));
  claudeAnswer = null;
  rightOrEmpty(t.lines);
  assert.ok(t.lines.slice(180, 240).every((zh) => zh === ''));
  assert.deepEqual(t.lines.slice(0, 180), right.slice(0, 180));
  assert.ok(logs.some((l) => /lines 121-240: line 164 answered for "Sentence 162 starts"; asking again/.test(l)), logs.join('\n'));

  // one line answered for the wrong English, numbering intact: caught too
  let bad = 1;
  claudeAnswer = (lines) =>
    touches(lines, 30) && bad-- > 0 ? lines.map((l) => (l.i === 30 ? { ...l, en_start: lines[29].en_start, zh: lines[29].zh } : l)) : lines;
  ({ t, logs } = await run_('m11-mismatch'));
  claudeAnswer = null;
  assert.deepEqual(t.lines, right);
  assert.ok(logs.some((l) => /line 31 answered for "ends with words"/.test(l)), logs.join('\n'));

  // DeepL: a batch in another order, or short, is never shifted onto the cues
  config.translate.deeplKey = 'deepl-test:fx';
  deeplMode = 'ok';
  for (const [what, change] of [
    ['out of order', (tr) => (tr.length > 10 ? [tr[1], tr[0], ...tr.slice(2)] : tr)],
    ['short', (tr) => tr.slice(1)],
  ]) {
    deeplAnswer = change;
    ({ t, logs } = await run_(`m11-deepl-${what}`));
    deeplAnswer = null;
    assert.deepEqual(t.lines, right, `DeepL ${what}: every line still its own`);
    assert.match(t.engine, /claude/, `DeepL ${what}: Claude takes over`);
    assert.ok(logs.some((l) => /DeepL failed/.test(l)), logs.join('\n'));
  }
  // and without Claude to take over, it fails rather than serve shifted lines
  config.translate.anthropicKey = '';
  deeplAnswer = (tr) => [tr[1], tr[0], ...tr.slice(2)];
  await assert.rejects(translateCues({ ...reference, hash: 'm11-noclaude' }, { log: quiet }), /out of order/);
  deeplAnswer = null;
  // a DeepL batch in order is used as it is
  ({ t } = await run_('m11-deepl'));
  assert.equal(t.engine, 'DeepL');
  assert.deepEqual(t.lines, right);

  config.translate.deeplKey = saved.deepl;
  config.translate.anthropicKey = saved.claude;
}

console.log('\n### Scenario M15: a chunk stopped at max_tokens is redone in halves; show notes reach every chunk');
{
  const { translateCues } = await import('../src/translate.js');
  const enLines = Array.from({ length: 1200 }, (_, k) => (k % 2 ? `ends with words number ${k}.` : `Sentence ${k} starts here and`));
  const reference = { cues: enLines.map((text) => ({ text })), hash: 'm15' };
  const right = enLines.map((l) => toZh(l));
  const saved = { deepl: config.translate.deeplKey, claude: config.translate.anthropicKey };
  config.translate.deeplKey = '';
  config.translate.anthropicKey = 'claude-test';
  const run_ = async (hash) => {
    const logs = [];
    const before = { chunks: calls.claude, notes: calls.claudeNotes, systems: calls.claudeSystems.length };
    const t = await translateCues({ ...reference, hash }, { log: (l) => logs.push(l) });
    return { t, logs, chunks: calls.claude - before.chunks, notes: calls.claudeNotes - before.notes, systems: calls.claudeSystems.slice(before.systems) };
  };

  // the whole chunk at lines 121-240 runs out of room: not failed, not asked
  // again at the same size, but asked in halves, and every line comes back
  claudeStop = (items) => (items.length === 120 && items.some((it) => it.i === 200) ? 'max_tokens' : null);
  calls.claudeMaxInFlight = 0;
  calls.claudeMaxTokens = [];
  let { t, logs, chunks, notes, systems } = await run_('m15-cap');
  claudeStop = null;
  assert.deepEqual(t.lines, right, 'every line translated after the halves');
  assert.equal(chunks, 10 + 2, 'ten chunks, then the capped one in two halves');
  assert.ok(logs.some((l) => /lines 121-240: stopped at max_tokens \(16000\); asking in halves/.test(l)), logs.join('\n'));
  assert.ok(calls.claudeMaxTokens.every((n) => n === 16000), `max_tokens: ${[...new Set(calls.claudeMaxTokens)]}`);
  assert.ok(calls.claudeMaxInFlight >= 2 && calls.claudeMaxInFlight <= 5, `at most 5 at once under the output-token limit: ${calls.claudeMaxInFlight}`);

  // show notes: one request per episode, reading all of it, and its text in every chunk's prompt
  assert.equal(notes, 1, 'one notes request per episode');
  const prompt = calls.notesPrompts.at(-1);
  assert.ok(enLines.every((l) => prompt.includes(l)), 'the notes request reads the whole English');
  assert.equal(systems.length, 12);
  assert.ok(systems.every((sys) => sys.includes('Andy = 安迪') && sys.includes('Red = 瑞德') && sys.includes('A banker in prison.')), 'every chunk gets the notes');
  assert.ok(logs.some((l) => /translation notes: 2 names \(claude-haiku-5-5\)/.test(l)), logs.join('\n'));
  assert.deepEqual(t.notes, NOTES, 'the notes are kept with the translation');

  // cached: no notes request, no chunk, and the notes come back from the cache
  // (this file runs without a cache, so one is turned on here)
  const cacheDir = config.cacheDir;
  config.cacheDir = mkdtempSync(path.join(tmpdir(), 'bisubs-cache-'));
  ({ notes } = await run_('m15-cached'));
  assert.equal(notes, 1);
  ({ t, chunks, notes } = await run_('m15-cached'));
  config.cacheDir = cacheDir;
  assert.equal(notes, 0, 'a cached translation makes no notes request');
  assert.equal(chunks, 0);
  assert.deepEqual(t.notes, NOTES);
  assert.deepEqual(t.lines, right);

  // the notes request fails: translated anyway, without notes, and logged
  notesMode = 'fail';
  ({ t, logs, chunks, notes, systems } = await run_('m15-nonotes'));
  notesMode = 'ok';
  assert.deepEqual(t.lines, right, 'translated without notes');
  assert.equal(notes, 1);
  assert.equal(chunks, 10);
  assert.ok(systems.every((sys) => !sys.includes('安迪')), 'no notes in the prompt');
  assert.ok(logs.some((l) => /translation notes failed: .*translating without notes/.test(l)), logs.join('\n'));
  assert.equal(t.notes, null);

  // a half that runs out of room too is left without Chinese, never failing the episode
  claudeStop = (items) => (items.some((it) => it.i === 200) ? 'max_tokens' : null);
  ({ t, logs } = await run_('m15-cap-always'));
  claudeStop = null;
  assert.deepEqual(t.lines.slice(0, 180), right.slice(0, 180));
  assert.ok(t.lines.slice(180, 240).every((zh) => zh === ''), 'the capped half has no Chinese');
  assert.deepEqual(t.lines.slice(240), right.slice(240));
  assert.ok(logs.some((l) => /lines 181-240: stopped at max_tokens .*its 60 line\(s\) left without Chinese/.test(l)), logs.join('\n'));

  config.translate.deeplKey = saved.deepl;
  config.translate.anthropicKey = saved.claude;
}

console.log('\n### Scenario 18: both translators fail → retried soon, not remembered for hours');
deeplMode = 'down';
claudeMode = 'down';
await assert.rejects(run({ imdbId: 'tt0111161', release, log: quiet }), (e) => e.code === 'NO_SUBTITLES' && e.transient === true);
claudeMode = 'ok';
deeplMode = 'ok';

console.log('\n### Scenario 19: a Chinese-original title with no Chinese anywhere is machine-translated too');
country = 'China';
calls.deeplTranslate = 0;
calls.claude = 0;
r = await run({ imdbId: 'tt0111161', release, log: quiet });
assert.equal(r.mode, 'translated');
assert.ok(r.degraded, 'rebuilt later so a human Chinese file can replace it');
assert.ok(calls.deeplTranslate + calls.claude > 0);
country = 'United States';

console.log('\n### Scenario 20: an existing Chinese subtitle (even an AI one from a site) wins over translating');
osChinese = true;
withSubdl = true;
subdlMode = 'ok';
r = await run({ imdbId: 'tt0111161', release, log: quiet });
assert.notEqual(r.mode, 'translated');

console.log('\n### Scenario 21: Wyzie finds the only Chinese file; its AI translations are skipped');
osChinese = false;
withSubdl = false;
assrtMode = 'none';
config.wyzie.apiKey = 'wyzie-test';
calls.claude = 0;
calls.deeplTranslate = 0;
r = await run({ imdbId: 'tt0111161', release, log: quiet });
assert.equal(r.mode, 'merged');
assert.equal(r.chosen.id, 'wyzie:1958483388');
assert.ok(!r.chosen.ai && !r.chosen.contentMarker, 'the free-plan advert does not make it look machine-translated');
assert.ok(!r.srt.includes('wyzie'), 'the advert is not in the result');
assert.equal(calls.claude + calls.deeplTranslate, 0, 'a human file wins over translating');
assert.deepEqual(calls.wyzieSearch.sort(), ['en/charlie', 'zh/charlie']);
assert.deepEqual(calls.wyzieDownload, ['/c/1/id/1958483388'], 'the AI entry is never downloaded');
config.wyzie.apiKey = '';

console.log('\n### Scenario 22: SubSource finds the only Chinese file (by IMDb id, then per language)');
config.subsource.apiKey = 'ss-test';
r = await run({ imdbId: 'tt0111161', release, log: quiet });
assert.equal(r.mode, 'merged');
assert.equal(r.chosen.id, 'subsource:77');
assert.deepEqual(calls.subsource.sort(), [
  'ss-test /api/v1/movies/search',
  'ss-test /api/v1/subtitles big_5_code',
  'ss-test /api/v1/subtitles chinese_bg_code',
  'ss-test /api/v1/subtitles english',
  'ss-test /api/v1/subtitles/77/download',
]);
assert.ok(r.srt.includes('你好，我们走吧。\nHello, let us go.'));

console.log('\n### Scenario 23: the only Chinese file is Traditional → shown in Simplified, unless turned off');
ssTraditional = true;
r = await run({ imdbId: 'tt0111161', release, log: quiet });
assert.equal(r.chosen.script, 'traditional');
assert.ok(r.srt.includes('他说他会回来的。\nHe said he would come back.'), 'converted');
assert.ok(!r.srt.includes('們'));
config.toSimplified = false;
r = await run({ imdbId: 'tt0111161', release, log: quiet });
assert.ok(r.srt.includes('他說他會回來的。'), 'kept as it is');
config.toSimplified = true;
ssTraditional = false;
config.subsource.apiKey = '';

console.log('\n### Scenario 24: the Zimuku & SubHD add-on finds the only Chinese file');
assert.deepEqual(calls.zhsub, [], 'not called while ZHSUB_URL is empty');
out = [];
await run({ imdbId: 'tt0111161', release, log: (l) => out.push(l) }).catch(() => {});
assert.match(out.join('\n'), /\[zhsubtitle\] skipped: ZHSUB_URL not set/);
config.zhsub.baseUrl = 'http://zhsub.mock:7000';
r = await run({ imdbId: 'tt0111161', release, log: quiet });
assert.equal(r.mode, 'merged');
assert.equal(r.chosen.id, 'zhsubtitle:zimuku_123_0');
assert.ok(r.chosen.release.score > 0, 'its release name is matched against the video');
assert.ok(r.srt.includes('你好，我们走吧。\nHello, let us go.'));
assert.deepEqual(calls.zhsub, [
  '/subtitles/movie/tt0111161.json',
  '/subtitles/dl/zimuku/zimuku_123_0/0/The.Shawshank.Redemption.1994.BluRay.1080p.[Chs.Zimuku].srt',
], 'downloaded from its path on our base URL; the English entry is not');
calls.zhsub = [];
await run({ imdbId: 'tt0412142', season: 1, episode: 6, log: quiet }).catch(() => {});
assert.equal(calls.zhsub[0], '/subtitles/series/tt0412142:1:6.json', 'an episode is asked as series with season and episode');

console.log('\n### Scenario 25: a failing or slow add-on does not stop the other providers');
config.subsource.apiKey = 'ss-test'; // SubDL is out: its daily limit was hit in scenario 13
for (const mode of ['down', 'slow']) {
  zhsubMode = mode;
  out = [];
  r = await run({ imdbId: 'tt0111161', release, log: (l) => out.push(l) });
  assert.match(out.join('\n'), mode === 'down' ? /\[zhsubtitle\] search failed: .*500/ : /\[zhsubtitle\] search failed: search timed out/);
  assert.equal(r.chosen.provider, 'subsource', `${mode}: SubSource's Chinese is still used`);
}
zhsubMode = 'ok';

console.log('\n### Scenario 26: the add-on\'s list and files may take longer than the shared HTTP limit');
// On the VPS an uncached list took 23 s and a Zimuku file 45 s; the shared limit is 20 s.
config.subsource.apiKey = ''; // the add-on is the only Chinese source here, as in scenario 24
const httpTimeoutMs = config.httpTimeoutMs;
config.httpTimeoutMs = 200;
config.zhsub.searchTimeoutMs = 1500;
config.zhsub.downloadTimeoutMs = 1500;
zhsubMode = 'slowHttp';
out = [];
r = await run({ imdbId: 'tt0111161', release, log: (l) => out.push(l) });
assert.equal(r.chosen.id, 'zhsubtitle:zimuku_123_0', `the slow list and file are waited for:\n${out.filter((l) => /zhsub/.test(l)).join('\n')}`);
config.httpTimeoutMs = httpTimeoutMs;
zhsubMode = 'ok';
config.zhsub.baseUrl = '';
config.subsource.apiKey = '';
osChinese = true;
withSubdl = true;
assrtMode = 'ok';

console.log('\n### Scenario 27: translate: false never calls a translator, it reports what it would translate');
osChinese = false;
withSubdl = false;
assrtMode = 'none';
calls.deeplTranslate = 0;
calls.claude = 0;
announced = 0;
r = await run({ imdbId: 'tt0111161', release, log: quiet, translate: false, onTranslate: () => announced++ });
assert.equal(r.mode, 'would-translate');
assert.equal(r.reference.provider, 'opensubtitles', 'the English reference it would translate');
assert.equal(r.srt, null);
assert.equal(calls.deeplTranslate + calls.claude, 0, 'no translator called');
assert.equal(announced, 0, 'no translation announced');
osChinese = true;
withSubdl = true;
assrtMode = 'ok';

console.log('\n### Scenario 28: cacheOnly: true never downloads; files not in the cache are "not cached"');
{
  const realFetch = globalThis.fetch;
  let downloads = 0;
  globalThis.fetch = (url, opts) => {
    const u = new URL(url);
    if (u.host.startsWith('dl.') || u.pathname.endsWith('/download') || u.pathname.endsWith('/detail')) downloads++;
    return realFetch(url, opts);
  };
  config.cacheDir = mkdtempSync(path.join(tmpdir(), 'bisubs-cache-'));
  try {
    out = [];
    await assert.rejects(run({ imdbId: 'tt0111161', release, log: (l) => out.push(l), translate: false, cacheOnly: true }), { code: 'NO_SUBTITLES' });
    assert.equal(downloads, 0, 'nothing downloaded with an empty cache');
    assert.match(out.join('\n'), /download failed \S+: not cached/);
    const filled = await run({ imdbId: 'tt0111161', release, log: quiet });
    assert.ok(downloads > 0, 'a normal run downloads (and fills the cache)');
    downloads = 0;
    r = await run({ imdbId: 'tt0111161', release, log: quiet, cacheOnly: true });
    assert.equal(downloads, 0, 'served from the cache only');
    assert.equal(r.chosen.id, filled.chosen.id, 'same choice from cached files');
    assert.equal(r.mode, filled.mode);
  } finally {
    globalThis.fetch = realFetch;
    config.cacheDir = '';
  }
}

console.log('\n### Scenario 29: compare-titles --compare exits 1 on a changed choice, 0 on an identical one');
{
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const tool = fileURLToPath(new URL('../bin/compare-titles.js', import.meta.url));
  const dir = mkdtempSync(path.join(tmpdir(), 'bisubs-regress-'));
  const title = (chosen) => ({ id: 'tt0111161', mode: 'merged', chosen, reference: 'opensubtitles:1', cues: 300, altShiftMs: null, sources: { answered: { opensubtitles: 2 }, failed: {} } });
  const write = (name, titles) => {
    const f = path.join(dir, name);
    writeFileSync(f, JSON.stringify({ date: '2026-12-18T00:00:00.000Z', titles }));
    return f;
  };
  const oldF = write('old.json', [title('subdl:7#a.chs.srt'), { id: 'tt0412142:1:6', mode: 'none', chosen: null, reference: null, cues: null, altShiftMs: null }]);
  const sameF = write('same.json', [title('subdl:7#a.chs.srt'), { id: 'tt0412142:1:6', mode: 'none', chosen: null, reference: null, cues: null, altShiftMs: null, sources: { answered: {}, failed: { assrt: 'down' } } }]);
  const changedF = write('changed.json', [title('assrt:99'), { id: 'tt0412142:1:6', mode: 'none', chosen: null, reference: null, cues: null, altShiftMs: null }]);
  const cmp = (against) => spawnSync(process.execPath, [tool, '--compare', oldF, '--against', against], { encoding: 'utf8' });
  const same = cmp(sameF);
  assert.equal(same.status, 0, `identical choices (only sources differ): ${same.stdout}${same.stderr}`);
  const changed = cmp(changedF);
  assert.equal(changed.status, 1, `changed choice: ${changed.stdout}${changed.stderr}`);
  assert.match(changed.stdout, /tt0111161:\n {2}chosen: "subdl:7#a\.chs\.srt" -> "assrt:99"/);
  assert.ok(!changed.stdout.includes('tt0412142'), 'only the titles that differ are printed');
}

console.log('\n### Scenario M3: the player\'s video hash reaches OpenSubtitles; a file made for it wins over a better-named one');
{
  // Only OpenSubtitles answers here. Without a hash, per language: one file
  // named exactly like the video (n) and one with a poor name (h). A search
  // with moviehash behaves like the real API (it changes what comes back):
  // it returns the poor-named file marked moviehash_match when the hash is
  // the video's, plus a file the normal search never finds (x), unmarked.
  // The texts differ a little so none is a duplicate.
  const realFetch = globalThis.fetch;
  const rot = (xs) => [...xs.slice(1), xs[0]];
  const H = '8e245d9679d31e12';
  const hashFiles = { hz: make(rot(zhS)), nz: make(zhS), xz: make(rot(rot(zhS))), he: make(rot(en)), ne: make(en), xe: make(rot(rot(en))) };
  const searched = [];
  const downloaded = [];
  const named = (k, lang) => ({ attributes: { subtitle_id: `n${k}`, language: lang, download_count: 900, release: 'The.Shawshank.Redemption.1994.1080p.BluRay.x264-SPARKS', files: [{ file_id: `n${k}`, file_name: 'The.Shawshank.Redemption.1994.1080p.BluRay.x264-SPARKS.srt' }] } });
  const poor = (k, lang, match) => ({ attributes: { subtitle_id: `h${k}`, language: lang, download_count: 10, moviehash_match: match, release: 'shawshank rip', files: [{ file_id: `h${k}`, file_name: 'shaw.srt' }] } });
  const other = (k, lang) => ({ attributes: { subtitle_id: `x${k}`, language: lang, download_count: 5000, moviehash_match: false, release: 'The.Shawshank.Redemption.1994.1080p.BluRay.x264-SPARKS', files: [{ file_id: `x${k}`, file_name: 'other.srt' }] } });
  globalThis.fetch = async (url, opts) => {
    const u = new URL(url);
    if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/subtitles')) {
      const hash = u.searchParams.get('moviehash');
      searched.push(`${u.searchParams.get('languages')} ${hash}`);
      const langs = u.searchParams.get('languages').split(',');
      const data = [];
      for (const [k, lang] of [['e', 'en'], ['z', 'zh-cn']]) {
        if (!langs.includes(lang)) continue;
        if (hash == null) data.push(named(k, lang), poor(k, lang, false));
        else data.push(...(hash === H ? [poor(k, lang, true)] : []), other(k, lang));
      }
      return json({ data });
    }
    const file = u.host === 'dl.example' && u.pathname.split('/').pop();
    if (file && hashFiles[file]) {
      downloaded.push(file);
      return new Response(toSrt(hashFiles[file]));
    }
    return realFetch(url, opts);
  };
  withSubdl = false;
  assrtMode = 'none';
  try {
    out = [];
    r = await run({ imdbId: 'tt0111161', release, log: (l) => out.push(l) });
    assert.deepEqual(searched.sort(), ['en null', 'ze,zh-ca,zh-cn,zh-tw null'], 'no hash, no moviehash in the search');
    assert.equal(r.chosen.id, 'opensubtitles:nz', 'without a hash the better-named Chinese file wins, as before');
    assert.equal(r.reference.id, 'opensubtitles:ne', 'without a hash the better-named English file is the reference');
    assert.ok(!/hash match/.test(out.join('\n')));
    const noHash = { downloaded: downloaded.splice(0).sort(), chosen: r.chosen.id, reference: r.reference.id };

    // A hash that matches nothing: the same files found, downloaded and chosen.
    searched.length = 0;
    r = await run({ imdbId: 'tt0111161', release, videoHash: 'ffffffffffffffff', log: quiet });
    assert.deepEqual(searched.sort(), ['en null', 'en,ze,zh-ca,zh-cn,zh-tw ffffffffffffffff', 'ze,zh-ca,zh-cn,zh-tw null'], 'the normal searches go without the hash; one extra search carries it');
    assert.deepEqual({ downloaded: downloaded.splice(0).sort(), chosen: r.chosen.id, reference: r.reference.id }, noHash, 'an unmatched hash changes nothing');

    searched.length = 0;
    out = [];
    r = await run({ imdbId: 'tt0111161', release, videoHash: H, videoSize: 1234567, log: (l) => out.push(l) });
    assert.deepEqual(searched.sort(), ['en null', `en,ze,zh-ca,zh-cn,zh-tw ${H}`, 'ze,zh-ca,zh-cn,zh-tw null']);
    assert.equal(r.chosen.id, 'opensubtitles:hz', `the hash-matched Chinese file is chosen:\n${out.join('\n')}`);
    assert.equal(r.reference.id, 'opensubtitles:he', 'the hash-matched English file is the reference');
    assert.match(out.join('\n'), /hash match: opensubtitles:hz/);
    assert.match(out.join('\n'), /hash match: opensubtitles:he/);
    assert.ok(!downloaded.some((f) => f.startsWith('x')), 'unmatched files of the hash search are not used');

    // Even a name that matches perfectly (score 1) does not beat the hash.
    const { pickEnglishReference } = await import('../src/pipeline.js');
    const cues = make(en);
    const best = pickEnglishReference([
      { id: 'named', release: { score: 1 }, cues, downloads: 900 },
      { id: 'hashed', release: { score: 1, hashMatch: true }, cues, downloads: 10 },
    ]);
    assert.equal(best.id, 'hashed');
  } finally {
    globalThis.fetch = realFetch;
    withSubdl = true;
    assrtMode = 'ok';
  }
}

console.log('\n### Scenario 31: no Chinese fits the first English file → the other English files are tried before giving up');
{
  const realFetch = globalThis.fetch;
  // Two cuts with their own, irregular timing; the same Chinese fits only cut B.
  const cut = (lines, seed, n = 800) => {
    let x = seed;
    let at = 20000;
    return Array.from({ length: n }, (_, i) => {
      x = (x * 1103515245 + 12345) % 2147483648;
      at += 1300 + (Math.floor(x / 65536) % 5000);
      return { start: at, end: at + 1100, text: `${lines[i % lines.length]}` };
    });
  };
  const zhLines = ['我们走吧。', '这里真的很安静。', '他说他会回来的。', '希望是美好的事情。', '我们在监狱里度过了很多年。'];
  const files = { ea: cut(en, 777), eb: cut([...en.slice(1), en[0]], 99), zb: cut(zhLines, 99), zx: cut(zhLines, 53) };
  const names = { ea: 'Film.1994.1080p.BluRay.x264-AAA', eb: 'Film.1994.1080p.BluRay.x264-AAA', zb: 'film', zx: 'film' };
  let listed = [];
  let hash = [];
  globalThis.fetch = async (url, opts) => {
    const u = new URL(url);
    if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/subtitles')) {
      const langs = u.searchParams.get('languages').split(',');
      const data = listed.filter((k) => langs.includes(k[0] === 'e' ? 'en' : 'zh-cn')).map((k, i) => ({ attributes: {
        subtitle_id: k, language: k[0] === 'e' ? 'en' : 'zh-cn', download_count: 900 - i, moviehash_match: hash.includes(k), release: names[k],
        files: [{ file_id: k, file_name: `${names[k]}.srt` }] } }));
      return json({ data });
    }
    if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/download')) return json({ link: `https://dl.example/${JSON.parse(opts.body).file_id}` });
    const f = u.host === 'dl.example' && files[u.pathname.split('/').pop()];
    if (f) return new Response(toSrt(f));
    return realFetch(url, opts);
  };
  withSubdl = false;
  assrtMode = 'none';
  const go = async (release = null, more = {}) => {
    out = [];
    return run({ imdbId: 'tt0111161', release, translate: false, log: (l) => out.push(l), ...more });
  };
  try {
    listed = ['ea', 'eb', 'zb'];
    r = await go();
    assert.equal(r.mode, 'merged', out.join('\n'));
    assert.equal(r.reference.id, 'opensubtitles:eb', 'the English file of the same cut');
    assert.equal(r.chosen.id, 'opensubtitles:zb');
    assert.match(out.join('\n'), /English reference changed to opensubtitles:eb/);
    // a Chinese file that fits neither is still refused
    listed = ['ea', 'eb', 'zx'];
    r = await go();
    assert.equal(r.mode, 'would-translate');
    assert.equal(r.reference.id, 'opensubtitles:ea');
    // the first English file matches the video better than the other pair does
    // (a well-named Chinese file does not help: the output follows the English)
    names.eb = 'film';
    names.zb = names.ea;
    listed = ['ea', 'eb', 'zb'];
    r = await go('Film.1994.1080p.BluRay.x264-AAA.mkv');
    assert.equal(r.mode, 'would-translate', 'human Chinese for another cut than the video is not used');
    names.eb = names.ea;
    hash = ['ea'];
    r = await go('Film.1994.1080p.BluRay.x264-AAA.mkv', { videoHash: '8e245d9679d31e12', videoSize: 1234567 });
    assert.equal(r.mode, 'would-translate', 'nor against a hash match');
    // Lines the chosen Chinese file leaves out come from the other one (fill.js).
    const own = (i) => '我们的' + String.fromCodePoint(...Array.from({ length: 6 }, (_, k) => 0x5200 + i * 6 + k));
    const full = files.eb.map((c, i) => ({ ...c, text: own(i) }));
    const missing = (i) => i % 40 === 20;
    files.zb = full.filter((_, i) => !missing(i));
    files.zx = full.map((c, i) => ({ ...c, text: `${c.text}呀` }));
    names.zb = names.ea;
    names.zx = 'film';
    hash = [];
    listed = ['eb', 'zb', 'zx'];
    r = await go('Film.1994.1080p.BluRay.x264-AAA.mkv');
    assert.equal(r.chosen.id, 'opensubtitles:zb');
    assert.match(out.join('\n'), /20 English line\(s\) without Chinese filled from opensubtitles:zx/);
    assert.ok(r.srt.includes(`${own(20)}呀\n`) && !r.srt.includes(`${own(21)}呀\n`), 'only the missing lines');
    // A line of one file that was not used does not keep the next file's out:
    // zx has line 20 too far off to use, zy has it in place.
    const late = { start: full[20].end + 300, end: full[20].end + 1300 };
    files.zx = full.map((c, i) => (i === 20 ? { ...c, ...late } : c)).filter((_, i) => i !== 21).map((c) => ({ ...c, text: `${c.text}呀` }));
    files.zy = full.map((c) => ({ ...c, text: `${c.text}啊` }));
    names.zy = 'film';
    listed = ['eb', 'zb', 'zx', 'zy'];
    r = await go('Film.1994.1080p.BluRay.x264-AAA.mkv');
    assert.match(out.join('\n'), /filled from opensubtitles:zx/);
    assert.ok(r.srt.includes(`${own(20)}啊\n`), out.join('\n'));
    config.fillGaps = false;
    r = await go('Film.1994.1080p.BluRay.x264-AAA.mkv');
    config.fillGaps = true;
    assert.ok(!r.srt.includes(own(20)), 'FILL_GAPS=false leaves them out');
    files.zb = cut(zhLines, 99);
    names.zb = 'film';
    // A file name that does not say which version it is: the second entry is
    // the other version, with the Chinese that fits it (v0.13).
    const scrambled = 'GF5SciVAxYMFuCMoVKRsU7UiOPfnWswq.mkv';
    const own2 = (mark) => zhLines.map((l) => `${mark}${l}`);
    files.za = cut(own2('甲'), 777);
    files.zb = cut(own2('乙'), 99);
    names.za = 'film';
    names.zb = 'film';
    listed = ['eb', 'ea', 'zb', 'za'];
    r = await go(scrambled);
    const [first, second] = r.reference.id === 'opensubtitles:eb' ? ['乙', '甲'] : ['甲', '乙'];
    assert.ok(r.srt.includes(first) && !r.srt.includes(second));
    assert.ok(r.altSrt?.includes(second) && !r.altSrt.includes(first), out.join('\n'));
    assert.match(out.join('\n'), /timing is a guess/);
    // no second version when the other English file has the same timing, when no
    // Chinese fits the other version, or when the name does say the version
    const { ea } = files;
    files.ea = cut(en, 99);
    r = await go(scrambled);
    assert.equal(r.altSrt, null);
    files.ea = ea;
    listed = r.reference.id === 'opensubtitles:eb' ? ['eb', 'ea', 'zb'] : ['ea', 'eb', 'za'];
    r = await go(scrambled);
    assert.equal(r.mode, 'merged');
    assert.equal(r.altSrt, null);
    listed = ['eb', 'ea', 'zb', 'za'];
    r = await go('Film.1994.1080p.BluRay.x264-AAA.mkv');
    assert.equal(r.altSrt, null);
    assert.ok(!/is a guess/.test(out.join('\n')));
    // A bilingual file kept in its own timing: the second entry must differ from
    // that, not from the reference.
    const shifted = (list, ms) => list.map((c) => ({ ...c, start: c.start + ms, end: c.end + ms }));
    files.ec = shifted(files.eb, 3000);
    files.zy = files.ec.map((c, i) => ({ ...c, text: `${zhLines[i % zhLines.length]}\n${c.text}` }));
    names.zy = 'Film One';
    names.ec = names.eb;
    listed = ['eb', 'ec', 'zy', 'zb'];
    r = await go('Film One.mkv');
    assert.equal(r.mode, 'bilingual', out.join('\n'));
    const firstTime = (srt) => srt.match(/\d\d:\d\d:\d\d,\d+/)[0];
    assert.ok(r.altSrt);
    assert.notEqual(firstTime(r.altSrt), firstTime(r.srt), out.join('\n'));
    // an episode works the same way
    listed = ['eb', 'ea', 'zb', 'za'];
    r = await run({ imdbId: 'tt0412142', season: 1, episode: 6, release: '0760424bae9d9e0afc932320567f0519.mkv', translate: false, log: (l) => out.push(l) });
    assert.ok(r.altSrt && r.altSrt !== r.srt, out.join('\n'));
    // the first reference fits: nothing changes
    files.zb = cut(zhLines, 99);
    hash = [];
    listed = ['eb', 'ea', 'zb'];
    r = await go();
    assert.equal(r.reference.id, 'opensubtitles:eb');
    assert.ok(!/reference changed/.test(out.join('\n')));
    // The best-named English file is timed for 23.976 pictures a second, the
    // Chinese files and the other English one for 24 (God of Gamblers, 1989).
    const slower = (list) => list.map((c) => ({ ...c, start: c.start * (24 / 23.976), end: c.end * (24 / 23.976) }));
    const film = cut(en, 99, 1500);
    const zhFilm = cut(zhLines, 99, 1500);
    files.es = slower(film);
    files.ef = film;
    files.zf = zhFilm;
    files.zg = shifted(zhFilm.filter((_, i) => i % 50 !== 7), 300);
    files.zs = slower(zhFilm.filter((_, i) => i % 60 !== 9));
    Object.assign(names, { es: 'Film.1994.1080p.BluRay.REMUX', ef: 'film', zf: 'Film.1994.720p.BluRay', zg: 'film', zs: 'film' });
    const video = 'Film.1994.1080p.BluRay.REMUX.DTS-HD.MA.5.1-XYZ.mkv';
    const speedChanged = () => /English reference changed to opensubtitles:ef .*timed for 23\.976/.test(out.join('\n'));
    listed = ['es', 'ef', 'zf', 'zg'];
    r = await go(video);
    assert.equal(r.reference.id, 'opensubtitles:ef', out.join('\n'));
    assert.ok(speedChanged(), out.join('\n'));
    const lastStart = (srt) => srt.match(/(\d\d):(\d\d):(\d\d),(\d+) -->/g).map((x) => x.match(/\d+/g).map(Number)).map(([h, m, sec, ms]) => ((h * 60 + m) * 60 + sec) * 1000 + ms).pop();
    assert.ok(Math.abs(lastStart(r.srt) - film.at(-1).start) < 500, 'the end of the film is in time');
    // one Chinese file is not enough, nor the same one in two scripts
    listed = ['es', 'ef', 'zf'];
    r = await go(video);
    assert.equal(r.reference.id, 'opensubtitles:es');
    files.zt = shifted(zhFilm, 300).map((c) => ({ ...c, text: `${c.text}呀` }));
    names.zt = 'film';
    listed = ['es', 'ef', 'zf', 'zt'];
    r = await go(video);
    assert.equal(r.reference.id, 'opensubtitles:es');
    // a Chinese file that sides with the reference
    listed = ['es', 'ef', 'zf', 'zg', 'zs'];
    r = await go(video);
    assert.equal(r.reference.id, 'opensubtitles:es', out.join('\n'));
    // also when it scores too low to be measured first
    const more = ['zh1', 'zh2', 'zh3'];
    more.forEach((k, j) => {
      files[k] = shifted(zhFilm.filter((_, i) => i % 50 !== j), 100 * j).map((c) => ({ ...c, text: `${c.text}${'啊吧呢'[j]}` }));
      names[k] = 'Film.1994.720p.BluRay';
    });
    files.zs = files.zs.filter((_, i) => i % 3);
    const perSite = config.maxOpenSubtitlesDownloads;
    config.maxOpenSubtitlesDownloads = 8;
    listed = ['es', 'ef', 'zf', 'zg', ...more, 'zs'];
    r = await go(video);
    assert.equal(r.reference.id, 'opensubtitles:es', out.join('\n'));
    // but not one for another version of the film (22 s off)
    files.zs = shifted(files.zs, 22000);
    r = await go(video);
    config.maxOpenSubtitlesDownloads = perSite;
    assert.equal(r.reference.id, 'opensubtitles:ef', out.join('\n'));
    // no other English file at that speed
    listed = ['es', 'zf', 'zg'];
    r = await go(video);
    assert.equal(r.reference.id, 'opensubtitles:es');
    // a reference made for this very video
    listed = ['es', 'ef', 'zf', 'zg'];
    names.es = 'Film.1994.1080p.BluRay.REMUX.DTS-HD.MA.5.1-XYZ';
    r = await go(video);
    assert.equal(r.reference.id, 'opensubtitles:es');
    names.es = 'film';
    hash = ['es'];
    r = await go(video, { videoHash: '8e245d9679d31e12', videoSize: 1234567 });
    assert.equal(r.reference.id, 'opensubtitles:es');
    hash = [];
  } finally {
    globalThis.fetch = realFetch;
    withSubdl = true;
    assrtMode = 'ok';
  }
}

console.log('\npipeline mock: all assertions passed');
