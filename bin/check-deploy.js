#!/usr/bin/env node
// Checks a running add-on after a deploy. Run inside the container:
//   node bin/check-deploy.js [imdb id | imdb id:season:episode]
// Prints one line per check and exits 1 if any fails. The add-on token is
// never printed: it shows as TOKEN.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, VERSION } from '../src/config.js';

// Exported for test/addon.js; run directly it checks 127.0.0.1:<PORT>.
export async function checkDeploy({ base, token = config.addonToken, lang = config.subtitleLang, version = VERSION, zhsubUrl = config.zhsub.baseUrl, id = 'tt1375666', titleOnly = false, print = console.log } = {}) {
  // An episode id ("tt0108778:1:1") is checked as one: the check names start
  // with "episode-", and only what the add-on itself does wrong fails, not a
  // source that is down or has nothing (an empty list, a file in one language).
  // titleOnly: just the list and the file, without version and sources.
  const episode = id.includes(':');
  const named = (n) => (episode ? `episode-${n}` : n);
  const hide = (s) => (token ? String(s).split(token).join('TOKEN') : String(s));
  const root = `${base}${token ? `/${token}` : ''}`;
  const failed = [];
  const report = (name, ok, detail) => {
    if (!ok) failed.push(name);
    print(hide(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`));
  };
  const get = async (url) => {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
      return { status: r.status, cache: r.headers.get('cache-control'), text: await r.text() };
    } catch (e) {
      return { status: 0, cache: null, text: '', error: e.message };
    }
  };

  // 1. version
  if (!titleOnly) {
    const m = await get(`${root}/manifest.json`);
    let mv;
    try { mv = JSON.parse(m.text).version; } catch {}
    report('version', m.status === 200 && mv === version, `manifest ${m.status} version ${mv ?? '-'}, package.json ${version}${m.error ? ` (${m.error})` : ''}`);
  }

  // 2. list
  const l = await get(`${root}/subtitles/${episode ? 'series' : 'movie'}/${id}.json`);
  let subs = null;
  try { subs = JSON.parse(l.text).subtitles; } catch {}
  const finished = l.cache === `max-age=${6 * 3600}, public` || l.cache === `max-age=${6 * 3600}`;
  const listOk = l.status === 200 && Array.isArray(subs)
    && subs.every((s) => s.lang === lang && typeof s.label === 'string' && s.label.length > 0)
    // Nothing found for an episode is answered with a shorter cache time.
    && (finished || l.cache === 'no-store' || (episode && Number(/^max-age=(\d+)/.exec(l.cache)?.[1]) <= 3600));
  report(named('list'), listOk, `${id} ${l.status}, ${Array.isArray(subs) ? subs.length : '-'} entries, lang ${[...new Set((subs || []).map((s) => s.lang))].join(',') || '-'} (want ${lang}), cache ${l.cache ?? '-'}`);

  // 3. main file, only when the list is finished
  if (listOk && finished && subs.length) {
    // The plain subtitle: the first entry may be the ASS copy with larger Chinese.
    const plain = subs.find((s) => s.id === `bilingual-${id}`) || subs[0];
    const f = await get(plain.url.replace(/^https?:\/\/[^/]+/, base));
    // Not only the first cues: films often open with Chinese-only credits.
    const cues = f.text.replace(/\r/g, '').split(/\n\n+/).slice(0, 100).map((c) => c.split('\n'));
    const isSrt = /^\d+\n\d\d:\d\d:\d\d,\d{3} --> /.test(f.text.replace(/\r/g, '').trimStart());
    const bilingual = cues.some((c) => /[\u4e00-\u9fff]/.test(c[2] || '') && /[A-Za-z]/.test(c[3] || ''));
    report(named('file'), f.status === 200 && f.cache === 'max-age=3600' && isSrt && (bilingual || episode), `${f.status}, cache ${f.cache ?? '-'}, srt ${isSrt}, Chinese+English cue ${bilingual}`);
  } else {
    print(`skip ${named('file')}: list not finished (run again in a minute)`);
  }

  // 4. sources: only free requests
  if (titleOnly) {
    // left to the film's check
  } else if (zhsubUrl) {
    const z = await get(`${zhsubUrl}/manifest.json`);
    report('source zhsubtitle', z.status === 200, `manifest ${z.status}${z.error ? ` (${z.error})` : ''}`);
  } else {
    print('skip source zhsubtitle: ZHSUB_URL not set');
  }

  print(failed.length ? `${failed.length} failed: ${failed.join(', ')}` : 'all checks passed');
  return failed;
}

const runDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (runDirectly) {
  const failed = await checkDeploy({ base: `http://127.0.0.1:${config.port}`, id: process.argv[2] || 'tt1375666' });
  process.exit(failed.length ? 1 : 0);
}
