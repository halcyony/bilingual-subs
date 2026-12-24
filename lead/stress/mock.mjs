// Preloaded into the real server: every site answers badly some of the time.
import { existsSync } from 'node:fs';
const { toSrt } = await import('../../src/subtitle.js');
const zh = ['你好，我们走吧。', '这个地方真的很安静。', '他说他会回来的。'];
const en = ['Hello, let us go.', 'This place is really quiet.', 'He said he would come back.'];
const time = (i, o = 0) => { const start = 5000 + o + i * 4000 + ((i * 7919) % 1900); return { start, end: start + 1500 }; };
const srt = (text, n = 300, o = 0) => toSrt(Array.from({ length: n }, (_, i) => ({ ...time(i, o), text: text(i) })));
const BODY = { en: srt((i) => `${en[i % 3]} ${i}`), zh: srt((i) => `甲${zh[i % 3]}`, 300, 1300), bi: srt((i) => `乙${zh[i % 3]}\n${en[i % 3]}`) };
const J = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'x-should-retry': 'false' } });
const sleep = (ms, signal) => new Promise((r, x) => { const t = setTimeout(r, ms); signal?.addEventListener('abort', () => { clearTimeout(t); x(signal.reason); }); });
const calm = () => existsSync(process.env.STRESS_CALM);
const R = Math.random;
const count = {};
// A bad answer, or null for a proper one.
async function bad(kind, signal) {
  if (calm()) return null;
  await sleep(R() < 0.15 ? 2000 + R() * 9000 : R() * 400, signal);
  const r = R();
  const pick = (n) => { count[`${kind}:${n}`] = (count[`${kind}:${n}`] || 0) + 1; };
  if (r < 0.05) { pick('drop'); throw new TypeError('fetch failed'); }
  if (r < 0.09) { pick('500'); return new Response('oops', { status: 500 }); }
  if (r < 0.12) { pick('429'); return new Response('slow down', { status: 429, headers: { 'retry-after': '1' } }); }
  if (r < 0.15) { pick('html'); return new Response('<html><body>Just a moment...</body></html>', { headers: { 'content-type': 'text/html' } }); }
  if (r < 0.17) { pick('cut'); return new Response('{"data":[{"attributes":{"subt'); }
  if (r < 0.19) { pick('null'); return J(null); }
  if (r < 0.21) { pick('types'); return J({ data: [null, 1, { attributes: null }, { attributes: { files: null, release: 5 } }], subtitles: [null, { id: null }, { lang: 7, path: null }], lines: [null], meta: null }); }
  if (r < 0.23) { pick('noise'); return new Response(crypto.getRandomValues(new Uint8Array(30000))); }
  if (r < 0.24) { pick('empty'); return new Response(''); }
  if (r < 0.26) { pick('halfbody'); return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(BODY.zh.slice(0, 4000))); setTimeout(() => c.error(new Error('terminated')), 30); } })); }
  return null;
}
const num = (s) => Number(/\d+/.exec(s || '0')[0]);
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url); const sig = opts.signal;
  if (u.host === 'api.anthropic.com') {
    const b = JSON.parse(opts.body);
    const f = await bad('claude', sig); if (f) return f;
    const msg = (t) => J({ id: 'm', type: 'message', role: 'assistant', model: b.model, content: [{ type: 'text', text: JSON.stringify(t) }], stop_reason: R() < 0.02 && !calm() ? 'max_tokens' : 'end_turn', stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 1000 } });
    if (b.output_config.format.schema.properties.glossary) return msg({ summary: 'S', register: 'R', glossary: [] });
    const c = b.messages[0].content; const items = JSON.parse(c.slice(c.indexOf('Translate:\n') + 11));
    const src = 'zh' in items[0] ? 'zh' : 'en';
    return msg({ lines: items.filter(() => calm() || R() > 0.01).map((it) => (src === 'zh' ? { i: it.i, zh_start: [...it.zh].slice(0, 6).join(''), en: `Line ${it.i}.` } : { i: it.i, en_start: it.en.split(' ').slice(0, 3).join(' '), zh: `第${it.i}行` })) });
  }
  const f = await bad(u.host, sig); if (f) return f;
  if (u.host === 'v3-cinemeta.strem.io') return J({ meta: { name: 'Mock Film', releaseInfo: '1999', country: 'United States' } });
  if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/subtitles')) {
    const t = num(u.searchParams.get('imdb_id') ?? u.searchParams.get('parent_imdb_id')); const isEn = u.searchParams.get('languages') === 'en';
    const se = u.searchParams.get('season_number') ? `.S0${u.searchParams.get('season_number')}E0${u.searchParams.get('episode_number')}` : '';
    if (!isEn && t % 4 === 0) return J({ data: [] }); // no Chinese: translated
    return J({ data: [0, 1, 2].map((n) => ({ attributes: { subtitle_id: `${t}-${n}`, language: isEn ? 'en' : 'zh-cn', download_count: 100 - n, release: `Mock.Film${se}.1999.WEB-${n}`, files: [{ file_id: t * 100 + n + (isEn ? 50 : 0), file_name: `Mock.Film${se}.${n}.srt` }], feature_details: se ? { season_number: 1, episode_number: 1 } : {} } })) });
  }
  if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/download')) return J({ link: `https://dl.mock/${JSON.parse(opts.body).file_id}` });
  if (u.host === 'dl.mock') return new Response(num(u.pathname) % 100 >= 50 ? BODY.en : BODY.zh);
  if (u.host === 'zhsub.mock') {
    if (u.pathname.startsWith('/file/')) return new Response(BODY.bi);
    const t = num(u.pathname.slice(u.pathname.indexOf('tt')));
    return J({ subtitles: t % 3 === 0 ? [{ id: `z${t}`, lang: 'chi', path: `/file/${t}/0`, movieReleaseName: 'Mock.Film.1999', subtitleFileName: 'z.srt' }] : [] });
  }
  if (u.host === 'wyzie.mock') return J([]);
  return new Response('not here', { status: 404 });
};
setInterval(() => { console.log(`RSS ${Math.round(process.memoryUsage().rss / 1e6)}`); }, 5000).unref();
