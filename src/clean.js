// Tidies the finished subtitle: adverts and translator credits are taken out,
// and a few mechanical text mistakes are repaired. Dialogue must never go, so
// a single word is never enough: it takes a web address, a contact number, or
// a credit label with a colon and a name. Timing is never touched.
//
// The Chinese words below are the ones src/fill.js already treats as credits
// (and, in the example that prompted this, a label ending in one of them).
// TODO: WeChat and chat group numbers written with Chinese labels are not
// recognised: no checked source for those words.

import { toSimplified } from './detect.js';

const HAN = /\p{Script=Han}/u;

// "字幕" and "翻译" turn up in dialogue; the others name a job on a subtitle.
const SPOKEN_LABEL = '字幕|翻译|翻譯';
const JOB_LABEL = '校对|校對|听译|聽譯|时间轴|時間軸|压制|壓制|制作组|製作組|论坛|論壇';
// "label: name", and nothing else: a name has no sentence punctuation.
const LABELLED = new RegExp(
  `^[-\\s【\\[(（]*\\p{Script=Han}{0,4}(${SPOKEN_LABEL}|${JOB_LABEL})[\\p{Script=Han}&/、]{0,4}\\s*[:：]\\s*([^:：。！？!?，,…]{1,24})$`,
  'u',
);
const JOB = new RegExp(JOB_LABEL);
// English dialogue about subtitles, so the Chinese label is probably speech.
const TALKS_ABOUT_IT = /translat|subtitl|caption|proofread|time ?line/i;

// The usual notice: "these subtitles are only for ...". Both words are needed.
const NOTICE = /仅供|僅供/;
const NOTICE_PART = /字幕|仅供|僅供|禁止/;

const URL = /(?:https?:\/\/|www\.)[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[\w\-./?=&%#]*)?|(?<![\w@.-])(?:[a-z0-9-]+\.)+(?:com|net|org|cn|cc|tv|info)(?![\w-])(?:\/[\w\-./?=&%#]*)?/i;
const CONTACT = /(?<![a-z])QQ[^\d\sa-z:：]{0,4}\s*[:：]\s*\d{5,}|^[-\s【\[(（]*QQ\s*\d{5,}|(?<![a-z])(?:wechat|weixin)\s*[:：]\s*[a-z0-9_-]{5,}/i;

// English adverts and credits. Only for lines without Chinese.
const SUBTITLE_SITE = /(?:opensubtitles|subscene|addic7ed|podnapisi|tvsubtitles|yts|yify)\.[a-z]{2,}/i;
const BY = /^\W*(?:[Ss]ubtitles?|SUBTITLES?|[Ss]ync(?:ed|hronized)?|[Rr]esync(?:ed)?)(?:\s*(?:and|&)\s*(?:[Cc]orrections?|[Cc]orrected|[Ss]ynced|[Tt]imed))?\s+(?:by|By|BY)\b\s*:?\s*(?=[A-Z0-9_@<[♪])/;

// Parts of a line that can be judged one by one, so dialogue sharing a line
// with a credit (two cues joined) stays. A space next to a colon, or between
// QQ and its number, does not separate.
const parts = (line) => line.split(/(?<![:：\s]|QQ)\s+(?![\s:：])/i).filter(Boolean);

const digitsOrDomain = (s) => {
  const url = s.match(URL)?.[0];
  if (url) return url.replace(/^https?:\/\//i, '').replace(/^www\./i, '').split('.').at(-2);
  return s.match(CONTACT)?.[0].match(/\d{5,}/)?.[0] ?? null;
};

// A line without Chinese that is nothing but an address or number, or an
// English subtitle advert or credit.
function otherCredit(line) {
  if (HAN.test(line)) return false;
  if (SUBTITLE_SITE.test(line) && URL.test(line)) return true;
  if (BY.test(line)) return true;
  return parts(line).every((p) => {
    const rest = p.replace(CONTACT, '').replace(URL, '');
    return rest !== p && !/[\p{L}\p{N}]/u.test(rest);
  });
}

// Notices and credits seen on real files that carry no address or colon, only
// taken at the start or end of the file. The Chinese words are copied from
// those files, some in Traditional; they are matched on the Simplified form of
// a line.
const has = (line, ...words) => words.every((w) => line.includes(toSimplified(w)));
const any = (line, ...words) => words.some((w) => has(line, w));
// "these subtitles are only for ...", or "only for study and exchange".
const isNotice = (s) => has(s, '仅供') && any(s, '字幕', '学习交流');
// Inside a cue that has such a notice: the group's own line, and "delete
// within 24 hours".
const groupLine = (s) => any(s, '论坛', '本作品') && any(s, '出品', '奉獻');
const deleteLine = (s) => has(s, '24', '小時', '刪除');
// "More great stuff at <address>": nothing is left of it without the address.
const moreAt = (s) => has(s, '更多精彩', '盡在') && URL.test(s);
// "OCR'd by ..., reposts must credit ...": both "repost" and "credit" (the
// note), and what it is a note about.
const creditMe = (s) => has(s, '转载', '注明') && (has(s, '字幕') || /(?<![a-z])OCR/i.test(s));
// "Compression:name Subtitles:name": two or more jobs with names, one of them
// a job done on the video file.
const TECH_JOB = '(?:compression|encod(?:ing|ed|er)|rip(?:ped|per)?|subtitles?|timing|sync(?:ed)?|translat(?:ion|ed|or))(?: by)?';
const TECH_LINE = new RegExp(`^(?:${TECH_JOB}\\s*[:：]\\s*[\\p{L}\\p{N}_@&\\[\\]-]{1,24}\\s*){2,}$`, 'iu');
const VIDEO_JOB = /(?:compression|encod(?:ing|ed|er)|rip(?:ped|per)?)(?: by)?\s*[:：]/i;
const DOWNLOADED = /^\W*downloaded from\W+(?=\S)/i;
const downloadedFrom = (l) => DOWNLOADED.test(l) && !/[\p{L}\p{N}]/u.test(l.replace(DOWNLOADED, '').replace(URL, '')) && URL.test(l);

// The lines of one cue near the start or end without those.
function withoutNotices(lines) {
  const inNotice = lines.some((l) => isNotice(toSimplified(l)));
  return lines.map((line) => {
    if (!HAN.test(line)) return (TECH_LINE.test(line) && VIDEO_JOB.test(line)) || downloadedFrom(line) ? '' : line;
    const s = toSimplified(line);
    if (moreAt(s) || (inNotice && (groupLine(s) || deleteLine(s)))) return '';
    const mustCredit = creditMe(s);
    const gone = (p) => {
      const sp = toSimplified(p);
      // With 字幕 the existing notice rule below takes the line apart.
      return (has(sp, '仅供', '学习交流') && !has(sp, '字幕')) || (mustCredit && (any(sp, '字幕', '转载', '注明') || /(?<![a-z])OCR/i.test(sp)));
    };
    const all = parts(line);
    const kept = all.filter((p) => !gone(p));
    return kept.length === all.length ? line : kept.join(' ');
  }).filter(Boolean);
}

// The lines of one cue without their adverts and credits.
function withoutCredits(lines, nearEdge) {
  // An address alone on the English line counts too, unless it is a known
  // subtitle site's or a credit.
  const english = lines.filter((l) => !HAN.test(l) && (!otherCredit(l) || !(SUBTITLE_SITE.test(l) || BY.test(l)))).join(' ').toLowerCase();
  const chinese = lines.filter((l) => HAN.test(l)).join(' ').toLowerCase();
  // The English says the same address or number: it is being spoken.
  const spoken = (p, other = english) => {
    const what = digitsOrDomain(p)?.toLowerCase();
    return Boolean(what) && what.length >= 3 && other.includes(what);
  };
  const contact = (p) => (URL.test(p) || CONTACT.test(p)) && !spoken(p);
  const all = lines.filter((l) => HAN.test(l)).flatMap(parts);
  const signs = all.filter((p) => LABELLED.test(p) || contact(p)).length + lines.filter(otherCredit).length;
  const credit = (p) => {
    if (contact(p)) return true;
    const label = p.match(LABELLED);
    if (!label) return false;
    if (signs >= 2) return true;
    if (TALKS_ABOUT_IT.test(english)) return false;
    // One "subtitles:" or "translation:" with a Chinese name is only taken at
    // the start or end of the file, where credits are.
    return JOB.test(label[1]) || /[a-z0-9]/i.test(label[2]) || nearEdge;
  };

  return lines.map((line) => {
    if (otherCredit(line)) return !SUBTITLE_SITE.test(line) && !BY.test(line) && spoken(line, chinese) ? line : '';
    if (!HAN.test(line)) return line;
    const notice = line.includes('字幕') && NOTICE.test(line);
    const kept = [];
    let dropped = false;
    let afterCredit = false;
    for (const p of parts(line)) {
      // "name: John Smith": the rest of a Latin name goes with its label.
      const drop = credit(p) || (notice && NOTICE_PART.test(p)) || (afterCredit && /^[a-z0-9_.&/-]+$/i.test(p));
      if (drop) dropped = true;
      else kept.push(p);
      afterCredit = drop;
    }
    return dropped ? kept.join(' ').replace(/(^|\s)-(?=\s*$)/, '').trim() : line;
  });
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' ' };
const FULL_WIDTH = { ',': '，', '?': '？', '!': '！', ':': '：', ';': '；' };

// Mechanical repairs only. Wrong characters are left alone: nothing here says
// for certain what was meant.
export function repairLine(line) {
  return line
    .replace(/&(amp|lt|gt|quot|apos|#39|nbsp);/g, (_, name) => ENTITIES[name])
    .replace(/<\/?(?:i|b|u|s|font|span)(?:\s[^<>]*)?\/?>/gi, '')
    .replace(/\{\\[^{}]*\}/g, '')
    .replace(/\\[Nnh](?![a-z])/g, ' ')
    .replace(/[\u200b\ufeff]/g, '')
    .replace(/(?<=\p{Script=Han})([,?!:;]) ?(?=\p{Script=Han})/gu, (_, c) => FULL_WIDTH[c])
    .replace(/(?<=\p{Script=Han})\.(?=\p{Script=Han})/gu, '。')
    .replace(/[ \t ]{2,}/g, ' ')
    .trim();
}

// Where credits usually are (as for machine-translation markers in detect.js).
const EDGE_CUES = 8;

// `cues`: finished cues ("Chinese\nEnglish", or one language). Returns
// { cues, removed, cut }: whole cues taken out, and cues that lost a line or
// part of one to a credit.
export function cleanCues(cues) {
  const out = [];
  let removed = 0;
  let cut = 0;
  cues.forEach((c, i) => {
    const lines = c.text.split('\n').map(repairLine).filter(Boolean);
    const nearEdge = i < EDGE_CUES || i >= cues.length - EDGE_CUES;
    const left = withoutCredits(nearEdge ? withoutNotices(lines) : lines, nearEdge);
    const changed = left.join('\n') !== lines.join('\n');
    const text = left.filter((l) => l && !/^-+$/.test(l)).join('\n');
    if (!text) removed++;
    else {
      if (changed) cut++;
      out.push({ ...c, text });
    }
  });
  return { cues: out, removed, cut };
}
