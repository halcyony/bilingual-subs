// A mocked OpenSubtitles and Cinemeta for test/next.js and test/restart.js.
// Each title's Chinese files are named by a letter; a file and its "copy"
// (A, A2) hold the same text under different ids.
import { config } from '../src/config.js';
import { toSrt } from '../src/subtitle.js';

const zh = ['你好，我们走吧。', '这个地方真的很安静。', '他说他会回来的。'];
const en = ['Hello, let us go.', 'This place is really quiet.', 'He said he would come back.'];
// Irregular gaps, so the aligner can tell the cues apart.
const time = (i) => {
  const start = 5000 + i * 4000 + ((i * 7919) % 1900);
  return { start, end: start + 1500 };
};
const marks = { A: '甲', B: '乙', C: '丙', Y: '戊', Z: '丁' };
const bilingual = (letter) => toSrt(Array.from({ length: 300 }, (_, i) => ({ ...time(i), text: `${marks[letter]}${zh[i % 3]}\n${en[i % 3]}` })));
// Y and Z have no English lines, so they are merged with the English file.
const chinese = (letter) => toSrt(Array.from({ length: 300 }, (_, i) => ({ ...time(i), text: `${marks[letter]}${zh[i % 3]}` })));
const english = toSrt(Array.from({ length: 300 }, (_, i) => ({ ...time(i), text: en[i % 3] })));
const englishTagged = toSrt(Array.from({ length: 300 }, (_, i) => ({ ...time(i), text: `[door slams] ${en[i % 3]}` })));
const json = (o) => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json' } });

export function mockSubs() {
  const realFetch = globalThis.fetch;
  // `titles`: imdb number -> Chinese file names, best first ('EN' adds English).
  // `releases`: a file name -> its release name.
  // `hold`: a file name or imdb number -> a promise its download waits for.
  const m = { titles: new Map(), hold: new Map(), searches: [], downloads: [], translatorCalls: [], failing: false, ai: new Set(), translate: false, tagged: false, releases: new Map() };
  // Ids come from title and name, so they are the same after a restart (the
  // download cache goes by them).
  const files = new Map(); // file id -> { body, title, name }
  const fileId = (title, name) => {
    const id = title * 1000 + ['A', 'A2', 'B', 'C', 'EN', 'Y', 'Z'].indexOf(name) + 1;
    files.set(id, { title, name, body: name === 'EN' ? (m.tagged ? englishTagged : english) : 'YZ'.includes(name) ? chinese(name) : bilingual(name[0]) });
    return id;
  };
  config.opensubtitles.apiKey = 'test';
  globalThis.fetch = async (url, opts) => {
    const u = new URL(url);
    if (u.hostname === '127.0.0.1') return realFetch(url, opts);
    if (/deepl|anthropic/.test(u.host)) {
      m.translatorCalls.push(url);
      throw new Error('translator must not be called');
    }
    if (u.host === 'v3-cinemeta.strem.io') return json({ meta: { name: 'Mock Film', releaseInfo: '1999', country: 'United States' } });
    if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/subtitles')) {
      const title = Number(u.searchParams.get('imdb_id'));
      const isEn = u.searchParams.get('languages') === 'en';
      if (!isEn) m.searches.push(title);
      if (m.failing) return new Response('down', { status: 500 });
      const names = (m.titles.get(title) || []).filter((n) => (n === 'EN') === isEn);
      return json({ data: names.map((name, i) => ({ attributes: { subtitle_id: String(fileId(title, name)), language: isEn ? 'en' : 'zh-cn', ai_translated: m.ai.has(name), download_count: 100 - i, release: m.releases.get(name) || 'Mock.Film.1999', files: [{ file_id: fileId(title, name), file_name: `${name}.srt` }] } })) });
    }
    if (u.host === 'api.opensubtitles.com' && u.pathname.endsWith('/download')) return json({ link: `https://dl.example/${JSON.parse(opts.body).file_id}` });
    if (u.host === 'dl.example') {
      const f = files.get(Number(u.pathname.slice(1)));
      m.downloads.push(`${f.title} ${f.name}`);
      await m.hold.get(f.name);
      await m.hold.get(f.title);
      return new Response(f.body);
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  m.restore = () => {
    globalThis.fetch = realFetch;
  };
  return m;
}
