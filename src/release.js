// Compare a video release filename with a subtitle's release name(s).
// Source and release group matter most for timing; resolution barely does.

const SOURCES = [
  ['remux', /\bremux\b/],
  ['bluray', /\b(blu-?ray|bdrip|brrip|bd25|bd50|bdremux)\b/],
  ['webdl', /\b(web-?dl|webdl)\b/],
  ['webrip', /\bweb-?rip\b/],
  ['web', /\bweb\b/],
  ['hdtv', /\bhdtv\b/],
  ['dvd', /\b(dvd-?rip|dvd|dvdscr|dvd5|dvd9)\b/],
  ['hdrip', /\bhd-?rip\b/],
];
const EDITIONS = /\b(extended|remastered|directors?[ .]?cut|unrated|imax|theatrical|criterion)\b/g;
// Theatrical against any of these is a different cut. Other pairs are not proof
// of one: they may name the same cut, and imax, remastered or criterion are not
// about the cut at all.
const LONGER_CUTS = ['extended', 'directorscut', 'directorcut', 'unrated'];
const NOISE = new Set(['x264', 'x265', 'h264', 'h265', 'hevc', 'avc', 'aac', 'dts', 'ac3', 'eac3', 'atmos', 'truehd', 'mkv', 'mp4', 'avi', 'srt', 'ass', 'hdr', 'sdr', 'dv', '10bit', '8bit']);

function norm(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/\.(mkv|mp4|avi|m4v|srt|ass|ssa|vtt|zip|rar)$/g, '')
    .replace(/[\[\](){}_]/g, ' ')
    .replace(/\.(?=\S)/g, ' ');
}

export function features(name) {
  const s = norm(name);
  const source = SOURCES.find(([, re]) => re.test(s))?.[0] || null;
  const resolution = s.match(/\b(2160p|1080p|720p|576p|480p|4k)\b/)?.[1] || null;
  const g = String(name || '').replace(/\.(mkv|mp4|avi|srt|ass)$/i, '').match(/([A-Za-z0-9]*)-([A-Za-z0-9]+)(?:\s*\[.*\])?$/);
  // "WEB-DL", "Blu-ray" or "WEB-Rip" at the end is the source, not a group.
  const pair = g && `${g[1]}-${g[2]}`.toLowerCase();
  const group = g && !SOURCES.some(([, re]) => pair.match(re)?.[0] === pair) ? g[2].toLowerCase() : null;
  const editions = [...s.matchAll(EDITIONS)].map((m) => m[1].replace(/[ .]/g, ''));
  const tokens = new Set(s.split(/[\s.\-+]+/).filter((t) => t.length > 1 && !NOISE.has(t) && !/^(19|20)\d{2}$/.test(t)));
  return { source, resolution, group, editions, tokens };
}

// Streaming service / broadcaster tags, and the timing family each belongs to.
// Korean broadcasters and the services that carry their broadcast cut share
// one family (18 Again S01E03: NEXT, JTBC and VIU English agree; Netflix's
// differs by up to 24 s). Every other service is its own family.
const SERVICES = {
  nf: 'netflix', netflix: 'netflix',
  amzn: 'amazon',
  dsnp: 'disney',
  hmax: 'max', max: 'max',
  atvp: 'apple',
  hulu: 'hulu',
  cr: 'crunchyroll',
  iqiyi: 'koreantv', iq: 'koreantv',
  viu: 'koreantv', tving: 'koreantv', wavve: 'koreantv',
  jtbc: 'koreantv', kbs: 'koreantv', mbc: 'koreantv', sbs: 'koreantv', tvn: 'koreantv', ocn: 'koreantv', ena: 'koreantv',
  next: 'koreantv',
};

// Tags that are also ordinary title words ("The Next Karate Kid", "Mad Max").
// They count only after the year / episode / date part of the name, where
// release tags sit; with no such marker they do not count at all.
const AMBIGUOUS = new Set(['next', 'max', 'cr', 'iq', 'ena']);
const MARKER = /^((19|20)\d{2}|s\d{1,2}e\d{1,4}|e\d{1,4}|\d{6}|\d{8})$/;

// Timing families named in a release, from its tokens.
export function serviceFamilies(name) {
  const tokens = norm(name).split(/[\s.\-+]+/);
  const marker = tokens.findIndex((t) => MARKER.test(t));
  const out = new Set();
  tokens.forEach((t, i) => {
    if (!SERVICES[t]) return;
    if (AMBIGUOUS.has(t) && (marker < 0 || i <= marker)) return;
    out.add(SERVICES[t]);
  });
  return out;
}

function editionConflict(a, b) {
  if ([...LONGER_CUTS, 'theatrical'].some((c) => a.includes(c) && b.includes(c))) return false;
  const against = (x, y) => x.includes('theatrical') && LONGER_CUTS.some((c) => y.includes(c));
  return against(a, b) || against(b, a);
}

const sameFamily = (a, b) => a === b || (['webdl', 'webrip', 'web'].includes(a) && ['webdl', 'webrip', 'web'].includes(b)) || (['remux', 'bluray'].includes(a) && ['remux', 'bluray'].includes(b));

// Returns { score: 0..1, why: string[] }.
export function releaseMatch(videoName, subNames) {
  if (!videoName) return { score: 0, why: ['no release given'] };
  const v = features(videoName);
  const vFam = serviceFamilies(videoName);
  let best = { score: 0, why: [] };
  for (const name of subNames || []) {
    const s = features(name);
    const sFam = serviceFamilies(name);
    const shareFamily = [...vFam].some((f) => sFam.has(f));
    let score = 0;
    const why = [];
    if (v.group && s.group && v.group === s.group) {
      score += 0.45;
      why.push(`group=${v.group}`);
    }
    if (v.source && s.source) {
      if (v.source === s.source) {
        score += 0.3;
        why.push(`source=${v.source}`);
      } else if (sameFamily(v.source, s.source) || (vFam.has('koreantv') && sFam.has('koreantv'))) {
        // Korean TV: HDTV and WEB-DL carry the same broadcast cut.
        score += 0.15;
        why.push(`source~${s.source}`);
      }
    }
    if (v.resolution && v.resolution === s.resolution) {
      score += 0.05;
      why.push(v.resolution);
    }
    const ed = v.editions.filter((e) => s.editions.includes(e));
    if (editionConflict(v.editions, s.editions)) {
      // Checked first, so a shared tag such as remastered cannot hide it.
      score -= 0.3;
      why.push('edition mismatch');
    } else if (ed.length) {
      score += 0.1;
      why.push(`edition=${ed.join('+')}`);
    } else if (!v.editions.length !== !s.editions.length) {
      score -= 0.1;
      why.push('edition not stated');
    } else if (v.editions.length) {
      // Keep the existing penalty while reporting disjoint explicit tags too.
      if (v.editions.length !== s.editions.length) score -= 0.1;
      why.push('edition mismatch');
    }
    if (vFam.size && sFam.size) {
      if (shareFamily) {
        score += 0.2;
        why.push(`service~${[...vFam].filter((f) => sFam.has(f)).join('+')}`);
      } else {
        score -= 0.2;
        why.push('service mismatch');
      }
    }
    // Small bonus for other shared tokens (streaming service tags, etc.).
    const shared = [...v.tokens].filter((t) => s.tokens.has(t)).length;
    score += 0.1 * (shared / Math.max(1, v.tokens.size));
    score = Math.max(0, Math.min(1, score));
    if (score > best.score) best = { score, why, name };
  }
  return best;
}
