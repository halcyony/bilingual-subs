import { config } from '../config.js';
import { getJson, getBuffer } from '../http.js';

const NAME = 'zhsubtitle';

// The owner's own Stremio add-on "Chinese Subtitles (Zimuku & SubHD)"
// (github.com/JinxAgain/stremio-zhsubtitle), reached at ZHSUB_URL. It takes
// the usual Stremio id (tt..., tt...:season:episode), looks the title up on
// Cinemeta, scrapes Zimuku and SubHD and answers with up to 8 entries, all
// "lang": "chi". Its config segment (lang, source, max_results) is optional
// and not used: the default is the bilingual-first ranking. The filename in
// the "extra" part is only a fallback there for titles Cinemeta doesn't know,
// so it is not sent. Each entry's file is served by the add-on as UTF-8 SRT
// (it unpacks archives itself). `movieReleaseName` is not the subtitle's own
// release: it is the title plus tags read from the subtitle's name
// (WEB-DL, 1080p, ...) and ends in "[Chs Zimuku]", "[Cht SubHD]" or
// "[Bilingual Zimuku]".
// Scraping two sites takes a while on a title it hasn't cached (12 h): on the
// VPS the list took 23 s and a Zimuku file 45 s. So both the search and each
// file get their own limits (ZHSUB_TIMEOUT_MS, ZHSUB_DOWNLOAD_TIMEOUT_MS)
// instead of the shared 6 s search / 20 s HTTP limits.
export const SEARCH_TIMEOUT_MS = config.zhsub.searchTimeoutMs;

const LABEL_LANG = (name) => {
  if (/\[\s*bilingual\b/i.test(name)) return 'zh+en';
  if (/\[\s*cht\b/i.test(name)) return 'zh-tw';
  return 'zh-cn';
};

export async function search({ imdbId, season, episode }, log) {
  const base = config.zhsub.baseUrl;
  if (!base) {
    log(`[${NAME}] skipped: ZHSUB_URL not set`);
    return [];
  }
  const episodeQuery = season != null && episode != null;
  const id = episodeQuery ? `${imdbId}:${season}:${episode}` : imdbId;
  const found = await getJson(`${base}/subtitles/${episodeQuery ? 'series' : 'movie'}/${id}.json`, { timeoutMs: config.zhsub.searchTimeoutMs });
  const out = [];
  const seen = new Set();
  for (const s of Array.isArray(found?.subtitles) ? found.subtitles : []) {
    if (!/^(chi|zho|zh)/i.test(String(s.lang || '')) || seen.has(s.id)) continue;
    // `url` is built from the Host header the add-on saw; its own `path` on
    // our base URL keeps the download on the same (internal) address.
    const url = s.path ? `${base}${s.path}` : s.url;
    if (!url) continue;
    seen.add(s.id);
    const names = [s.movieReleaseName, s.subtitleFileName].filter(Boolean);
    out.push({
      provider: NAME,
      byId: true, // asked by IMDb id
      id: `${NAME}:${s.id}`,
      releases: names,
      labelLang: LABEL_LANG(`${s.label || ''} ${s.subtitleFileName || ''}`),
      downloads: 0,
      flags: { aiTranslated: false, machineTranslated: false },
      text: [s.label, ...names].filter(Boolean).join(' '),
      download: async () => [{ name: s.subtitleFileName || `${s.id}.srt`, data: await getBuffer(url, { timeoutMs: config.zhsub.downloadTimeoutMs }) }],
    });
  }
  return out;
}
