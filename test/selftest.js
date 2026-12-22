// Offline checks for the content-analysis pieces (no network, no API keys).
// Run: npm test
import assert from 'node:assert/strict';
import iconv from 'iconv-lite';
import AdmZip from 'adm-zip';
import SevenZip from '7z-wasm';
import { decode } from '../src/encoding.js';
import { parse, toSrt } from '../src/subtitle.js';
import { classify, scriptOf, machineTranslationMarker } from '../src/detect.js';
import { releaseMatch, features, serviceFamilies } from '../src/release.js';
import { align } from '../src/align.js';
import { mergeBilingual } from '../src/merge.js';
import { pickEnglishReference, alternateTiming, dialogueWinner } from '../src/pipeline.js';
import { extractArchive, looksLikeSubtitle } from '../src/archive.js';
import { scoreCandidate } from '../src/score.js';
import { parseVideoId, absoluteEpisodeOf, nameMatchesEpisode, pickEpisodeFiles, runningTotal, episodeTitleOf, episodeTitlesMatch, distinctiveWords, wordCounts } from '../src/episode.js';
import { titleInNames } from '../src/providers/assrt.js';
import { resolveAnimeId } from '../src/anime.js';
import { config } from '../src/config.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const zhS = ['你好，我们走吧。', '这个地方真的很安静。', '他说他会回来的。', '希望是一件好事。', '我们在监狱里过了很多年。'];
const zhT = ['你好，我們走吧。', '這個地方真的很安靜。', '他說他會回來的。', '希望是一件好事。', '我們在監獄裡過了很多年。'];
const en = ['Hello, let us go.', 'This place is really quiet.', 'He said he would come back.', 'Hope is a good thing.', 'We spent many years in prison.'];

// Irregular gaps so alignment has a unique best offset.
const make = (lines, n = 60, offset = 0) => {
  let t = 5000;
  return Array.from({ length: n }, (_, i) => {
    const start = t + offset;
    const dur = 1200 + ((i * 7919) % 2500);
    t += dur + 300 + ((i * 104729) % 4000);
    return { start, end: start + dur, text: lines[i % lines.length] };
  });
};

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};

await test('decode GBK', () => {
  const r = decode(iconv.encode(toSrt(make(zhS)), 'gbk'));
  assert.equal(r.encoding, 'gbk');
  assert.ok(r.text.includes('希望是一件好事'));
});

await test('decode Big5', () => {
  const r = decode(iconv.encode(toSrt(make(zhT)), 'big5'));
  assert.equal(r.encoding, 'big5');
  assert.ok(r.text.includes('監獄'));
});

await test('decode UTF-8 with BOM and UTF-16LE', () => {
  const s = toSrt(make(zhS));
  assert.equal(decode(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(s)])).encoding, 'utf-8');
  assert.equal(decode(Buffer.concat([Buffer.from([0xff, 0xfe]), iconv.encode(s, 'utf16le')])).encoding, 'utf-16le');
});

await test('Simplified vs Traditional by t2s diff ratio', () => {
  assert.equal(scriptOf(zhS.join('').repeat(5)).script, 'simplified');
  const t = scriptOf(zhT.join('').repeat(5));
  assert.equal(t.script, 'traditional');
  assert.ok(t.t2sRatio > 0.1, `ratio ${t.t2sRatio}`);
});

await test('classify zh / en / bilingual', () => {
  assert.equal(classify(make(zhS)).lang, 'zh');
  assert.equal(classify(make(en)).lang, 'en');
  assert.equal(classify(make(zhS.map((z, i) => `${z}\n${en[i]}`))).lang, 'bilingual');
});

await test('bilingual ASS with separate per-language Dialogue lines', () => {
  const ev = make(zhS).flatMap((c, i) => {
    const t = (ms) => `0:${String(Math.floor(ms / 60000)).padStart(2, '0')}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}.${String(Math.floor((ms % 1000) / 10)).padStart(2, '0')}`;
    return [`Dialogue: 0,${t(c.start)},${t(c.end)},CN,,0,0,0,,{\\fn微软雅黑}${c.text}`, `Dialogue: 0,${t(c.start)},${t(c.end)},EN,,0,0,0,,${en[i % en.length]}`];
  });
  const ass = `[Script Info]\nTitle: x\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n${ev.join('\n')}\n`;
  const cues = parse(ass, 'x.ass');
  assert.equal(cues.length, 60);
  assert.equal(cues[0].start, 5000);
  assert.equal(classify(cues).lang, 'bilingual');
});

await test('episode ids and file-name episode matching', () => {
  assert.deepEqual(parseVideoId('tt0412142:1:6'), { imdbId: 'tt0412142', season: 1, episode: 6 });
  assert.deepEqual(parseVideoId('tt0111161'), { imdbId: 'tt0111161', season: null, episode: null });
  assert.equal(parseVideoId('nope'), null);
  const cases = [
    ['House.S01E06.720p.chs.srt', true], ['House.S01E07.chs.srt', false], ['house.1x06.srt', true],
    ['House.S01E01-22.DVDRip.eng', true], ['House.S02E06.srt', false], ['豪斯医生.第一季.第六集.ass', true],
    ['第06集.srt', true], ['House.EP06.srt', true], ['House Season 1 Complete', null], ['House.S01.E06.srt', true],
  ];
  for (const [name, want] of cases) assert.equal(nameMatchesEpisode(name, 1, 6), want, name);
});

await test('vector drawing lines left in converted SRTs are dropped', () => {
  const srt = [
    '1', '00:00:01,000 --> 00:00:27,000', 'm 20 0 l 209 0 b 218 0 229 11 229 20 l 229 209 b 229 218 218 228 209 228', '',
    '2', '00:00:01,000 --> 00:00:27,000', 'm 71 60 b 71 0 161 0 161 60 b 161 120 71 120 71 60', '■', '',
    '3', '00:00:30,000 --> 00:00:32,000', '你好，我们走吧。', 'Hello, let us go.', '',
    '4', '00:00:33,000 --> 00:00:35,000', 'Room 101 is on the left', '',
  ].join('\n');
  const cues = parse(srt, 'x.srt');
  assert.equal(cues.length, 2, JSON.stringify(cues));
  assert.equal(cues[0].text, '你好，我们走吧。\nHello, let us go.');
  assert.equal(cues[1].text, 'Room 101 is on the left');
});

await test('mislabeled Arabic decoded as GBK is not treated as Chinese', () => {
  const ar = ['لو لم أكن أهتم', 'أكثر مما يمكن للكلمات أن تقول', 'هل كنت سأشعر بهذه الطريقة؟', 'إذا لم يكن هذا حباً', 'لا أعتقد أن مدير المتجر يحبني كثيراً'];
  const { text } = decode(iconv.encode(toSrt(make(ar)), 'win1256'));
  const cls = classify(parse(text, 'x.srt'));
  assert.notEqual(cls.lang, 'zh');
  assert.ok(cls.garbled, JSON.stringify(cls));
});

await test('AI / machine translation markers', () => {
  assert.ok(machineTranslationMarker('', [{ text: '本字幕由AI翻译' }]));
  assert.ok(machineTranslationMarker('Machine translated from English', []));
  assert.equal(machineTranslationMarker('Shawshank.1994.1080p.BluRay-SPARKS', make(en)), null);
});

await test('release matching', () => {
  const v = 'The.Shawshank.Redemption.1994.1080p.BluRay.x264-SPARKS.mkv';
  const same = releaseMatch(v, ['The.Shawshank.Redemption.1994.720p.BluRay.x264-SPARKS']);
  const web = releaseMatch(v, ['The Shawshank Redemption (1994) [NF][WEBDL-1080p]-OzONE']);
  assert.ok(same.score > 0.7, JSON.stringify(same));
  assert.ok(web.score < 0.3, JSON.stringify(web));
});

await test('a conflicting cut ranks below an unstated one', () => {
  const name = (ed) => `Example.2020.${ed ? `${ed}.` : ''}1080p.BluRay-GROUP`;
  const match = (video, sub) => releaseMatch(name(video), [name(sub)]);
  const close = (m, score, reason, label) => {
    assert.ok(Math.abs(m.score - score) < 1e-9, `${label}: ${JSON.stringify(m)}`);
    if (reason) assert.ok(m.why.includes(reason), `${label}: ${JSON.stringify(m)}`);
  };
  const shared = match('Extended', 'Extended');
  const unstated = match('Extended', '');
  const conflict = match('Extended', 'Theatrical');
  assert.ok(shared.score > unstated.score && unstated.score > conflict.score, JSON.stringify([shared, unstated, conflict]));
  close(shared, 1, 'edition=extended', 'shared');
  close(unstated, 0.78, 'edition not stated', 'sub silent');
  close(match('', 'Theatrical'), 0.8, 'edition not stated', 'video silent');
  close(conflict, 0.58, 'edition mismatch', 'conflict');
  close(match('', ''), 0.9, null, 'none');
  for (const cut of ['Extended', 'Directors.Cut', 'Director.Cut', 'Unrated']) {
    for (const [v, s] of [[cut, 'Theatrical'], ['Theatrical', cut]]) {
      assert.ok(match(v, s).score < match(v, '').score, `${v} vs ${s}`);
      assert.ok(match(v, s).why.includes('edition mismatch'), `${v} vs ${s}`);
    }
  }
  // a shared neutral tag does not hide the conflict
  const remastered = match('Theatrical.Remastered', 'Extended.Remastered');
  assert.ok(remastered.why.includes('edition mismatch') && !remastered.why.some((w) => w.startsWith('edition=')), JSON.stringify(remastered));
  assert.ok(remastered.score < match('Theatrical.Remastered', '').score, JSON.stringify(remastered));
  // a shared cut tag means no conflict
  assert.ok(match('Theatrical.Extended', 'Extended').why.includes('edition=extended'));
  // pairs that do not prove a different cut: no penalty, as before
  for (const [v, s] of [['Extended', 'Unrated'], ['Extended', 'Directors.Cut'], ['Unrated', 'Directors.Cut'], ['IMAX', 'Remastered'], ['Criterion', 'IMAX'], ['Theatrical', 'Remastered'], ['Extended', 'Criterion']]) {
    const m = match(v, s);
    close(m, releaseMatch(name(v), [name('')]).score + 0.1, null, `${v} vs ${s}`);
  }
});

await test('a release ending in WEB-DL or Blu-ray has no release group', () => {
  assert.equal(features('Some.Show.S01E01.1080p.WEB-DL').group, null);
  assert.equal(features('Movie.2010.1080p.Blu-ray').group, null);
  assert.equal(features('Movie.2010.720p.WEB-Rip.mkv').group, null);
  assert.equal(features('Movie.2010.1080p.WEB-NTb').group, 'ntb');
  assert.equal(features('Movie.2010.1080p.BluRay.x264-SPARKS').group, 'sparks');
  const m = releaseMatch('Some.Show.S01E01.1080p.AMZN.WEB-DL', ['Other.Release.S01E01.720p.NF.WEB-DL']);
  assert.ok(!m.why.some((w) => w.startsWith('group=')), JSON.stringify(m));
});

await test('English timed for the same cut (streaming service) is preferred', () => {
  const tving = '18.Again.2020.S01E03.2160p.30fps.TVING.WEB-DL.HEVC.10bit.AAC-QHstudIo.mp4';
  const nf = '[ENG] 18.Again.S01E03.KOREAN.NF.WEB-DL.H265-CM';
  const tv = ['18.Again.S01E03.200928.720p_NEXT', '18-어게인.18.Again.E03.200928.1080p.JTBC.WEB-DL.x264.AAC-Deresisi-VIU', '18.Again.E03.200928.HDTV.H264-NEXT-VIU'];
  const nfScore = releaseMatch(tving, [nf]).score;
  for (const name of tv) {
    const m = releaseMatch(tving, [name]);
    assert.ok(m.score > nfScore, `${name}: ${JSON.stringify(m)} vs NF ${nfScore}`);
  }
  // Korean TV family: HDTV vs WEB-DL still counts as a source match
  assert.ok(releaseMatch(tving, [tv[2]]).why.includes('source~hdtv'), JSON.stringify(releaseMatch(tving, [tv[2]])));
  // a Netflix video still prefers the Netflix file
  const nfVideo = '18.Again.S01E03.1080p.NF.WEB-DL.DDP2.0.x264-CM.mkv';
  for (const name of tv) assert.ok(releaseMatch(nfVideo, [nf]).score > releaseMatch(nfVideo, [name]).score, name);
  // the English reference follows the score
  const file = (id) => ({ id, flags: {}, downloads: id === nf ? 900 : 0, release: releaseMatch(tving, [id]), cues: [{ start: 0, end: 900, text: 'Hi.' }] });
  assert.equal(pickEnglishReference([file(nf), file(tv[2])]).id, tv[2]);
  // no service on one side: no change from before
  const plain = 'Some.Show.S01E01.1080p.WEB-DL.x264-GRP.mkv';
  const before = releaseMatch(plain, ['Some.Show.S01E01.1080p.WEB-DL.x264-OTHER']).score;
  assert.ok(!releaseMatch(plain, ['Some.Show.S01E01.1080p.NF.WEB-DL.x264-OTHER']).why.some((w) => w.startsWith('service')));
  assert.ok(releaseMatch(plain, ['Some.Show.S01E01.1080p.NF.WEB-DL.x264-OTHER']).score >= before - 0.01);
});

await test('Title words are not read as streaming services', () => {
  // ambiguous tags inside the title words, before the year: no service
  assert.equal(serviceFamilies('The.Next.Karate.Kid.1994.1080p.BluRay.x264').size, 0);
  assert.equal(serviceFamilies('Mad.Max.Fury.Road.2015.1080p.WEB-DL').size, 0);
  // no year or episode marker: ambiguous tags do not count
  assert.equal(serviceFamilies('Max.Payne.1080p.WEB-DL').size, 0);
  // after the year / episode / date part they still count
  assert.deepEqual([...serviceFamilies('18.Again.S01E03.200928.720p_NEXT')], ['koreantv']);
  assert.deepEqual([...serviceFamilies('Show.2021.1080p.MAX.WEB-DL')], ['max']);
  // unambiguous tags count anywhere
  assert.deepEqual([...serviceFamilies('Show.NF.1080p.WEB-DL')], ['netflix']);
  // a title word does not change the score against a service-tagged file
  const video = 'The.Next.Karate.Kid.1994.1080p.BluRay.x264-GRP.mkv';
  assert.ok(!releaseMatch(video, ['The.Next.Karate.Kid.1994.1080p.NF.WEB-DL.x264-OTHER']).why.some((w) => w.startsWith('service')));
});

await test('Japanese is not taken for Chinese', () => {
  const ja = ['お前は何をしているんだ？', '今日は本当に寒いですね。', '彼はもう帰ってこないと思う。', '希望は良いものだよ。', '私たちは長い間ここにいた。'];
  assert.equal(classify(make(ja)).lang, 'other');
  assert.equal(classify(make(ja.map((j, i) => `${j}\n${en[i]}`))).lang, 'other');
  // a stray "の" in a Chinese file changes nothing
  assert.equal(classify(make([...zhS.slice(1), '东京の夜'])).lang, 'zh');
});

await test('alignment recovers a 3.2s offset', async () => {
  const ref = make(en, 200);
  const shifted = make(zhS, 200, 3200);
  const r = await align(ref, shifted);
  assert.ok(Math.abs(r.medianShiftMs + 3200) <= 150, `median ${r.medianShiftMs}`);
});

await test('merge puts Chinese on line 1, English on line 2', () => {
  const merged = mergeBilingual(make(zhS, 10), make(en, 10));
  assert.equal(merged.length, 10);
  assert.equal(merged[0].text, `${zhS[0]}\n${en[0]}`);
});

const cue = (start, end, text) => ({ start, end, text });

await test('a Chinese line covering two English cues shows under both', () => {
  const zh = [cue(0, 4000, '如果让你回家  回到美国的孩子身边')];
  const enCues = [cue(0, 2000, 'How would you like to go home?'), cue(2100, 4000, 'To America. To your children.')];
  assert.deepEqual(mergeBilingual(zh, enCues), [cue(0, 4000, '如果让你回家  回到美国的孩子身边\nHow would you like to go home? To America. To your children.')]);
  // two speakers: the Chinese dashes are carried over to the English
  const two = mergeBilingual([cue(0, 4000, '-这是你家吗  -对')], [cue(0, 1500, 'This is your house?'), cue(1600, 4000, "Mine and Mal's, yes.")]);
  assert.equal(two[0].text, "-这是你家吗  -对\n- This is your house? - Mine and Mal's, yes.");
  // not joined past two subtitle lines of English
  const long = mergeBilingual(zh, [cue(0, 2000, 'x'.repeat(50)), cue(2100, 4000, 'y'.repeat(40))]);
  assert.equal(long.length, 2);
});

await test('a Chinese cue matching no English cue does not overlap other cues', () => {
  const enCues = [cue(0, 2000, 'Hello there.'), cue(5000, 7000, 'Goodbye.')];
  const out = mergeBilingual([cue(0, 2000, '你好'), cue(1500, 4000, '你们要听话')], enCues);
  assert.deepEqual(out.map((c) => [c.start, c.end, c.text]), [[0, 2000, '你好\nHello there.'], [2000, 4000, '你们要听话'], [5000, 7000, 'Goodbye.']]);
  // too little free time left: it joins the cue it overlaps most
  const squeezed = mergeBilingual([cue(1900, 2400, '等等')], [cue(0, 2000, 'Wait.'), cue(2300, 5000, 'What?')]);
  assert.deepEqual(squeezed.map((c) => c.text), ['等等\nWait.', 'What?']);
});

await test('English lines inside a Chinese file are not repeated', () => {
  const out = mergeBilingual([cue(0, 2000, '你好\nHello.'), cue(3000, 5000, '101.')], [cue(0, 2000, 'Hello.'), cue(3000, 5000, '101.')]);
  assert.deepEqual(out.map((c) => c.text), ['你好\nHello.', '101.']);
});

await test('hearing-impaired extras are left out of the English line', () => {
  const out = mergeBilingual(
    [cue(3000, 5000, '嘿')],
    [cue(0, 2000, '[DOOR SLAMS]'), cue(3000, 5000, 'SKYLER: Hey.'), cue(6000, 8000, '- [laughs]\n- Yes. (sighs)'), cue(9000, 10000, '- Mal!\n- Cobb!')],
    { soundTags: false },
  );
  assert.deepEqual(out.map((c) => c.text), ['嘿\nHey.', 'Yes.', '- Mal! - Cobb!']);
});

await test('sound tags and speaker labels are kept by default', () => {
  const out = mergeBilingual(
    [cue(3000, 5000, '嘿')],
    [cue(0, 2000, '[DOOR SLAMS]'), cue(3000, 5000, 'SKYLER: Hey.'), cue(6000, 8000, '- [laughs]\n- Yes. (sighs)'), cue(9000, 10000, '[dramatic music\nplaying]'), cue(11000, 12000, '\u266a \u266a')],
  );
  assert.deepEqual(out.map((c) => c.text), ['[DOOR SLAMS]', '嘿\nSKYLER: Hey.', '- [laughs] - Yes. (sighs)', '[dramatic music playing]', '\u266a \u266a']);
});

await test('a sound-only cue takes no Chinese line and is not joined: Chinese attaches as without it', () => {
  // the Chinese line overlaps the tag cue more than the dialogue cue
  const zh = [cue(900, 3000, '快走')];
  const en = [cue(0, 2400, '[alarm blaring]'), cue(2000, 3000, 'Go!')];
  assert.deepEqual(mergeBilingual(zh, en).map((c) => c.text), ['[alarm blaring]', '快走\nGo!']);
  // two dialogue cues under one Chinese line are still joined across a tag cue
  const long = [cue(0, 4000, '如果让你回家  回到美国的孩子身边')];
  const lines = [cue(0, 2000, 'MAL: How would you like to go home?'), cue(2000, 2100, '(sighs)'), cue(2100, 4000, 'To America. [rain] To your children.')];
  assert.deepEqual(mergeBilingual(long, lines).map((c) => c.text), [
    '如果让你回家  回到美国的孩子身边\nMAL: How would you like to go home? To America. [rain] To your children.',
    '(sighs)',
  ]);
  const bare = mergeBilingual(long, lines, { soundTags: false });
  assert.deepEqual(bare.map((c) => [c.start, c.end]), [[0, 4000]]);
});

await test('the 84-character join limit counts the text without tags', () => {
  const zh = [cue(0, 4000, '你好')];
  const en = [cue(0, 2000, `[a very long sound description here] ${'x'.repeat(40)}`), cue(2100, 4000, `JOHN: ${'y'.repeat(40)}`)];
  assert.equal(mergeBilingual(zh, en).length, 1);
});

await test('the English reference is a whole file when there is one', () => {
  const file = (id, flags = {}, downloads = 0) => ({ id, flags, release: { score: 0 }, downloads, cues: [cue(0, 900, 'Hi.')] });
  const cd1 = file('cd1', { multiPart: true }, 900);
  const foreign = file('foreign', { foreignPartsOnly: true }, 900);
  assert.equal(pickEnglishReference([cd1, foreign, file('whole')]).id, 'whole');
  assert.equal(pickEnglishReference([cd1]).id, 'cd1', 'used when nothing else exists');
});

await test('second-timing votes 1.0 s and 1.1 s apart count as one timing', () => {
  const c = (ms) => ({ alignment: { medianShiftMs: -ms, timing: { kind: 'offset', fpsRatio: 1 } } });
  assert.deepEqual(alternateTiming([c(1000), c(1100), c(3000)], 0), { shiftMs: 1100, support: 2 });
  assert.equal(alternateTiming([c(100), c(14000 + 2000)], 0), null, 'too small or too large');
});

await test('zip extraction', async () => {
  const zip = new AdmZip();
  zip.addFile('a.chs.srt', Buffer.from(toSrt(make(zhS))));
  zip.addFile('readme.txt', Buffer.from('x'));
  const files = await extractArchive('x.zip', zip.toBuffer());
  assert.deepEqual(files.map((f) => f.name), ['a.chs.srt']);
});

await test('7z extraction', async () => {
  const sz = await SevenZip({ print: () => {}, printErr: () => {} });
  sz.FS.writeFile('/a.cht.srt', Buffer.from(toSrt(make(zhT))));
  sz.callMain(['a', '/t.7z', '/a.cht.srt']);
  const files = await extractArchive('t.7z', Buffer.from(sz.FS.readFile('/t.7z')));
  assert.deepEqual(files.map((f) => f.name), ['a.cht.srt']);
});

const timingCases = {
  'in-sync': (t) => t,
  offset: (t) => t + 2500,
  fps: (t) => t * (25 / 23.976),
  drift: (t) => (t > 1200000 ? t + 6000 : t + 500),
};
for (const useAlass of [true, false]) {
  await test(`timing verdicts (${useAlass ? 'alass' : 'built-in aligner'})`, async () => {
    const ref = make(en, 600);
    for (const [name, f] of Object.entries(timingCases)) {
      const cues = make(zhS, 600).map((c) => ({ ...c, start: f(c.start), end: f(c.start) + (c.end - c.start) }));
      const { timing } = await align(ref, cues, { useAlass });
      const want = name === 'fps' ? 'offset' : name;
      assert.equal(timing.kind, want, `${name}: ${JSON.stringify(timing)}`);
      // Only alass can re-time a drifting file section by section.
      assert.equal(timing.fixed, name !== 'drift' || useAlass, `${name} fixed`);
    }
  });
}

const cand = (o) => ({ cues: make(en), release: { score: 0 }, alignment: null, ...o });
const timing = (kind, fixed = true, medianShiftMs = 0) => ({ medianShiftMs, timing: { kind, fixed } });

await test('score ordering: bilingual beats a perfect Chinese-only file', () => {
  const bi = scoreCandidate(cand({ lang: 'bilingual', script: 'traditional', alignment: timing('offset', true, 9000) }), { refCueCount: 120 });
  const zh = scoreCandidate(cand({ lang: 'zh', script: 'simplified', release: { score: 1 }, alignment: timing('in-sync') }), { refCueCount: 60 });
  assert.ok(bi.total > zh.total, `${bi.total} vs ${zh.total}`);
});

await test('score ordering: uncorrectable drift loses the bilingual bonus', () => {
  const bi = scoreCandidate(cand({ lang: 'bilingual', script: 'simplified', alignment: timing('drift', false) }), { refCueCount: 60 });
  const zh = scoreCandidate(cand({ lang: 'zh', script: 'traditional', alignment: timing('in-sync') }), { refCueCount: 60 });
  assert.ok(zh.total > bi.total, `${zh.total} vs ${bi.total}`);
});

await test('score ordering: any human file beats an AI one', () => {
  const ai = scoreCandidate(cand({ lang: 'bilingual', script: 'simplified', release: { score: 1 }, alignment: timing('in-sync'), ai: 'flag' }), { refCueCount: 60 });
  const zh = scoreCandidate(cand({ lang: 'zh', script: 'traditional', alignment: timing('drift', false) }), { refCueCount: 600 });
  assert.ok(zh.total > ai.total, `${zh.total} vs ${ai.total}`);
});

await test('English in Windows-1252 keeps its apostrophes and accents', () => {
  const lines = ['Don’t stop now.', 'Café at nine…', 'It’s fine, really.', 'We’ll see about that.', 'She said “hello” to him.'];
  const r = decode(iconv.encode(toSrt(make(lines)), 'win1252'));
  assert.equal(r.encoding, 'windows-1252');
  assert.ok(r.text.includes('Don’t stop now.'), r.text.slice(0, 120));
  assert.ok(r.text.includes('Café at nine…'));
  assert.equal(classify(parse(r.text, 'x.srt')).lang, 'en');
});

await test('mostly-English GBK file with a few Chinese lines is still read as GBK', () => {
  const lines = [...en, ...en, ...en, '字幕组制作，谢谢观看'];
  const r = decode(iconv.encode(toSrt(make(lines, 64)), 'gbk'));
  assert.equal(r.encoding, 'gbk');
  assert.ok(r.text.includes('字幕组制作'));
});

await test('UTF-8 with one damaged byte is still read as UTF-8', () => {
  const good = Buffer.from(toSrt(make(zhS)));
  const r = decode(Buffer.concat([good.subarray(0, 500), Buffer.from([0xff]), good.subarray(500)]));
  assert.equal(r.encoding, 'utf-8');
  const cues = parse(r.text, 'x.srt');
  assert.equal(cues.length, 60);
  assert.equal(classify(cues).lang, 'zh');
});

await test('SRT without blank lines between cues', () => {
  const src = make(en, 30);
  const tight = toSrt(src).replace(/\n\n/g, '\n');
  const cues = parse(tight, 'x.srt');
  assert.equal(cues.length, 30);
  assert.deepEqual(cues.map((c) => c.text), src.map((c) => c.text), 'cue numbers must not leak into the text');
  // a cue whose own text is a number keeps it when blank lines are present
  assert.equal(parse('1\n00:00:01,000 --> 00:00:02,000\n1994\n\n2\n00:00:03,000 --> 00:00:04,000\nHello there\n', 'x.srt')[0].text, '1994');
});

await test('anime pack file names and running-total episode numbers', () => {
  assert.equal(nameMatchesEpisode('[Group] Show - 02 [1080p].srt', 1, 2), true);
  assert.equal(nameMatchesEpisode('[Group] Show - 03v2 (1080p) [ABCD1234].ass', 1, 2), false);
  assert.equal(nameMatchesEpisode('Movie - 1080p.srt', 1, 2), null);
  assert.equal(runningTotal({ 1: 24, 2: 24 }, 2, 2), 26);
  assert.equal(runningTotal({ 1: 24 }, 1, 2), null);
  assert.equal(runningTotal({ 2: 24 }, 2, 2), null);
  const pack = ['[G] Show - 02 [1080p].ass', '[G] Show - 26 [1080p].ass', '[G] Show - 27 [1080p].ass'].map((name) => ({ name }));
  assert.deepEqual(pickEpisodeFiles(pack, 2, 2, 26).map((f) => f.name), ['[G] Show - 26 [1080p].ass']);
  assert.deepEqual(pickEpisodeFiles(pack, 1, 2, null).map((f) => f.name), ['[G] Show - 02 [1080p].ass']);
  const seasoned = ['Show.S02E02.srt', 'Show.S02E03.srt'].map((name) => ({ name }));
  assert.deepEqual(pickEpisodeFiles(seasoned, 2, 2, 26).map((f) => f.name), ['Show.S02E02.srt']);
  assert.deepEqual(pickEpisodeFiles([{ name: 'whatever.srt' }], 2, 2, 26).map((f) => f.name), ['whatever.srt']);
});

await test('long-running anime: absolute episode number from the release name', () => {
  const op = ['One Piece'];
  assert.equal(absoluteEpisodeOf('One.Piece.S23E10.Episode.1165.1080p.CR.WEB-DL.DDP2.0.H.264-Kitsune', op), 1165);
  assert.equal(absoluteEpisodeOf('One.Piece.E1165.1080p.WEB.mkv', op), 1165);
  assert.equal(absoluteEpisodeOf('[SubsPlease] One Piece - 1165 (1080p) [ABCD1234].mkv', op), 1165);
  assert.equal(absoluteEpisodeOf('One.Piece.1165.1080p.WEB.mkv', op), 1165);
  assert.equal(absoluteEpisodeOf('Detective.Conan.1150.720p.WEB.mkv', ['Detective Conan']), 1150);
  // No absolute number: the E of S23E10, a resolution or a year is not one.
  assert.equal(absoluteEpisodeOf('One.Piece.S23E10.1080p.WEB.mkv', op), null);
  assert.equal(absoluteEpisodeOf('One.Piece.1080p.WEB.mkv', op), null);
  assert.equal(absoluteEpisodeOf('House.S01E05.Paternity.1080p.mkv', ['House']), null);
  assert.equal(absoluteEpisodeOf('Show - 2019 (1080p).mkv', ['Show']), null);
  // Subtitle files named by the absolute number, as season 1 or with none.
  assert.deepEqual(pickEpisodeFiles([{ name: 'One.Piece.S01E1165.chs.srt' }], 23, 10, 1165).map((f) => f.name), ['One.Piece.S01E1165.chs.srt']);
  const pack = ['One Piece - 1164.ass', 'One Piece - 1165.ass', 'One.Piece.Episode.1166.ass'].map((name) => ({ name }));
  assert.deepEqual(pickEpisodeFiles(pack, 23, 10, 1165).map((f) => f.name), ['One Piece - 1165.ass']);
  assert.equal(nameMatchesEpisode('Show - 2019 (1080p).srt', 1, 2), null);
});

await test('error pages are not mistaken for subtitles', () => {
  assert.equal(looksLikeSubtitle(Buffer.from('<html><body>Daily limit reached</body></html>')), false);
  assert.equal(looksLikeSubtitle(Buffer.from('{"error":"api_download_limit_exceeded"}')), false);
  assert.equal(looksLikeSubtitle(Buffer.from(toSrt(make(en)))), true);
  assert.equal(looksLikeSubtitle(iconv.encode(toSrt(make(zhS)), 'utf16le')), true);
  assert.equal(looksLikeSubtitle(Buffer.from('[Script Info]\n\n[Events]\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Hi\n')), true);
});

await test('assrt hits must carry the title', () => {
  assert.equal(titleInNames('Heat', ['Heat.1995.REMASTERED.BDRip.X264.iNT-TLF']), true);
  assert.equal(titleInNames('Heat', ['The Heat’s On']), false);
  assert.equal(titleInNames('Heat', ['ER.S01.1080p.WEBRip.DDP2.0.x264']), false);
  assert.equal(titleInNames('The Dark Knight', ['The.Dark.Knight.2008.1080p.BluRay']), true);
  assert.equal(titleInNames('The Dark Knight', ['Dark.Shadows.2012']), false);
  assert.equal(titleInNames('Harry Potter and the Sorcerer’s Stone', ['Harry.Potter.and.the.Philosophers.Stone.2001']), true);
  assert.equal(titleInNames('The Shawshank Redemption', ['不知道', 'The.Shawshank.Redemption.1994.2160p']), true);
});

await test('SRT omits cues with no duration after rounding and keeps valid dialogue', () => {
  const srt = toSrt([
    { start: -2, end: 0.3, text: 'Before first millisecond' },
    { start: 1250.1, end: 1250.4, text: 'Collapsed after rounding' },
    { start: 1500, end: 1400, text: 'Reversed timing' },
    { start: -10, end: 500, text: 'Still visible' },
    { start: 2000, end: 3000, text: '\u4f60\u597d\nHello.' },
    { start: 3010, end: 5030, text: 'Oh.' },
  ]);
  assert.doesNotMatch(srt, /Before first millisecond|Collapsed after rounding|Reversed timing/);
  assert.deepEqual(parse(srt), [
    { start: 0, end: 500, text: 'Still visible' },
    { start: 2000, end: 3000, text: '\u4f60\u597d\nHello.' },
    { start: 3010, end: 5030, text: 'Oh.' },
  ]);
});

await test('cues shifted to before 0:00 are dropped, not written as zero-length cues', () => {
  const srt = toSrt([
    { start: -3000, end: -1000, text: 'gone' },
    { start: -500, end: 800, text: 'partly before the start' },
    { start: 1000, end: 2000, text: 'normal' },
  ]);
  assert.ok(!srt.includes('gone'));
  assert.ok(srt.startsWith('1\n00:00:00,000 --> 00:00:00,800\npartly before the start\n'), srt);
  assert.equal(parse(srt, 'x.srt').length, 2);
});

await test('Chinese file names inside a zip are read as GBK', async () => {
  // Build a zip with an ASCII placeholder name, then put the GBK bytes in its place
  // (same length), the way Chinese zip tools store names without the UTF-8 flag.
  const z = new AdmZip();
  z.addFile('XXXXXX.srt', Buffer.from(toSrt(make(zhS))));
  const buf = z.toBuffer();
  const from = Buffer.from('XXXXXX.srt');
  const to = iconv.encode('第06集.srt', 'gbk');
  assert.equal(to.length, from.length);
  for (let i = buf.indexOf(from); i !== -1; i = buf.indexOf(from, i + 1)) to.copy(buf, i);
  const files = await extractArchive('pack.zip', buf);
  assert.deepEqual(files.map((f) => f.name), ['第06集.srt']);
  assert.equal(nameMatchesEpisode(files[0].name, 1, 6), true, 'the episode number is found in the repaired name');
  // A UTF-8 name is left alone.
  const z2 = new AdmZip();
  z2.addFile('第06集.srt', Buffer.from(toSrt(make(zhS))));
  assert.deepEqual((await extractArchive('pack.zip', z2.toBuffer())).map((f) => f.name), ['第06集.srt']);
});

await test('anime films have no season, and a guessed season is logged', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bisubs-anime-'));
  writeFileSync(
    path.join(dir, 'anime-list-full.json'),
    JSON.stringify([
      { kitsu_id: 1, type: 'MOVIE', imdb_id: 'tt0000001' },
      { kitsu_id: 2, type: 'TV', imdb_id: 'tt0000002', season: { tvdb: 2 }, episode_offset: { tvdb: 10 } },
      { kitsu_id: 3, type: 'TV', imdb_id: 'tt0000003' },
    ]),
  );
  config.cacheDir = dir;
  const lines = [];
  const log = (l) => lines.push(l);
  assert.deepEqual(await resolveAnimeId('kitsu:1', log), { imdbId: 'tt0000001', season: null, episode: null });
  assert.deepEqual(await resolveAnimeId('kitsu:1:1', log), { imdbId: 'tt0000001', season: null, episode: null }, 'a film sent with an episode number');
  assert.deepEqual(await resolveAnimeId('kitsu:2:3', log), { imdbId: 'tt0000002', season: 2, episode: 13 });
  assert.equal(lines.length, 0, 'no guess, nothing logged');
  assert.deepEqual(await resolveAnimeId('kitsu:3:4', log), { imdbId: 'tt0000003', season: 1, episode: 4 });
  assert.match(lines.join('\n'), /kitsu:3:4: the list gives no season, assuming season 1/);
  assert.equal(await resolveAnimeId('kitsu:999:1', log), null);
});

await test('the version comes from package.json only', async () => {
  const { readFileSync } = await import('node:fs');
  const { VERSION } = await import('../src/config.js');
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(VERSION, pkg.version);
  assert.equal(config.userAgent, `stremio-bilingual-subs v${pkg.version}`);
  assert.ok(!readFileSync(new URL('../src/addon.js', import.meta.url), 'utf8').match(/pkgVersion = '\d/), 'no hard-coded version in addon.js');
});

await test('episode title from a release name, and title matching', () => {
  assert.equal(episodeTitleOf('Kitchen.Nightmares.US.S09E01.Freddys.Steak.House.1080p.DSNP.WEB-DL.DDP5.1.H.264-RAWR'), 'freddys steak house');
  assert.equal(episodeTitleOf('18.Again.2020.S01E03.2160p.NF.WEB-DL.DDP2.0.HDR.H.265-GRP'), null, 'no words between the number and the tags');
  assert.equal(episodeTitleOf('The.Daily.Show.2024.03.15.Jon.Stewart.720p.WEB.h264-GRP'), 'jon stewart', 'date-style episode');
  assert.equal(episodeTitleOf('House.S01E05.Occams.Razor.2004.1080p.BluRay.x264-GRP'), 'occams razor', 'title before the year');
  assert.equal(episodeTitleOf('Show.S01E02-GRP'), null, 'a release group is not a title');
  assert.equal(episodeTitleOf(null), null);
  const show = ['Kitchen Nightmares'];
  assert.equal(episodeTitlesMatch('freddys steak house', "Freddy's Steak House", show), true);
  assert.equal(episodeTitlesMatch('Freddys Steak House', 'Kitchen Nightmares: Freddy\'s Steak House', show), true, 'show name in front is ignored');
  assert.equal(episodeTitlesMatch('freddys steak house', 'Kitchen Nightmares: Road to Super Bowl LIX', show), false);
  assert.equal(episodeTitlesMatch('freddys steak house', '"Kitchen Nightmares" ', show), null, 'show name only: unknown');
  assert.equal(episodeTitlesMatch('freddys steak house', '', show), null, 'untitled: unknown');
  assert.equal(episodeTitlesMatch('the reckoning part 1', 'Reckoning (1)', []), true, 'filler words ignored; shorter title inside the longer');
});

await test('episode title words looked for in the dialogue', () => {
  const show = ['Kitchen Nightmares'];
  assert.deepEqual(distinctiveWords('freddys steak house', show), ['freddy', 'steak', 'house']);
  assert.deepEqual(distinctiveWords('the return of the kitchen nightmares 2', show), ['return'], 'show name anywhere, common words and numbers dropped');
  assert.deepEqual(distinctiveWords('Kitchen Nightmares', show), []);
  const counts = wordCounts(['freddy', 'steak'], ["Welcome to Freddy's!", 'FREDDY, the steaks are raw.', 'Freddie?']);
  assert.deepEqual(counts, { freddy: 2, steak: 1 }, 'possessive and plural count; other spellings do not');
  assert.deepEqual(wordCounts(['constructor'], ['nothing here']), { constructor: 0 });
  const words = ['freddy', 'steak', 'house'];
  const ep = (episode, freddy, steak, house) => ({ episode, counts: { freddy, steak, house } });
  assert.equal(dialogueWinner(words, [ep(10, 9, 4, 2), ep(11, 0, 5, 1)]), 10, 'steak and house are in both: freddy decides');
  assert.equal(dialogueWinner(words, [ep(10, 9, 4, 2), ep(11, 6, 5, 1)]), null, 'freddy in both: nothing tells them apart');
  assert.equal(dialogueWinner(['freddy', 'grill'], [ep(10, 3, 0, 0), ep(11, 0, 0, 0), ep(12, 2, 0, 0)].map((s) => ({ ...s, counts: { freddy: s.counts.freddy, grill: 0 } }))), null, '3 vs 2: not clearly more');
  assert.equal(dialogueWinner(words, [ep(10, 1, 4, 2), ep(11, 0, 3, 1)]), null, 'one mention is not enough');
  assert.equal(dialogueWinner(words, [ep(10, 5, 3, 1)]), 10, 'one episode checked: every word present');
  assert.equal(dialogueWinner(words, [ep(10, 5, 3, 0)]), null, 'one episode checked: a word missing');
  assert.equal(dialogueWinner(words, []), null);
});

console.log(`\n${passed} passed`);
