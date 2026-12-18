# Notes

## Review backlog (findings 16 to 36)

From the full code review done with Fable on 2026-11-15. Findings 1 to 15 (groups A and B) were applied in v0.7.0.

How to use: work one group at a time ("Apply group C from NOTES.md, with tests, then show me the diff before pushing"). Line numbers are from commit `7daa4a5`, before the v0.7.0 changes, so some have moved; find the code by the function or file named. "Verified" means a check was run; "inferred" means from reading the code only.

Decided on 2026-11-15: 26 yes, 29 leave, 36 yes (AI translation when nothing else exists), 34 and 35 yes (more sources), 32 yes. Done in the commit after 709789c, see each item.

### C. Smaller edge cases

Status: 16, 18 and 19 are done (committed in 69c26d1 and deployed). 17 is done: files with more than 5% kana are "other". In 1,094 cached files with Chinese characters the highest kana share was 0.04%, and none changed class. No real Japanese file was tried, only test sentences.

**16. Anime ID mapping gaps** (src/anime.js:27, src/anime.js:93; verified counts)
The `movie` flag is computed but never used. 1,178 of 8,004 mapped Kitsu entries have no season and default to season 1. Unknown how Nuvio sends anime movies.
Fix: treat MOVIE entries as movies; log when the season is a guess. Risk: low.

**17. Japanese can pass as Chinese** (src/detect.js:65-69; verified on a small sample)
Fix: classify as "other" when kana is over about 5% of the text. Risk: very low.

**18. Chinese file names inside zips can be garbled** (src/archive.js:16-19; partly verified)
GBK name bytes read as UTF-8 are garbage, so `第06集` would not match. Not confirmed what adm-zip does by default.
Fix: decode the raw name as GBK when it is not valid UTF-8. Risk: low.

**19. Cues shifted before 0:00 become zero-length** (src/subtitle.js:99-100; verified)
Fix: drop cues that end at or before 0. Risk: none.

### D. Merge quality

Status: 20, 21, 22, 23 and 25 are done. 24 is done too: a Traditional result is converted to Simplified character by character (TO_SIMPLIFIED=false turns it off); tested in the mock only, since none of the real titles tried picked a Traditional file.
- Compared on 17 Chinese files of 5 titles (House S01E06, Friends S01E01, Breaking Bad S01E01, Shawshank, Inception), each merged with its English reference: English-only cues went from 1,957 to 620 and cues overlapping in time from 83 to 22. Most English-only cues left are untranslated interjections ("Oh.", "Mm."); the overlaps left are in the source files themselves.
- Real results: House S01E06 lost its "[Woman's Voice]" style tags (666 to 644 cues); Friends S01E01 changed by one cue; Shawshank, Inception and Breaking Bad use bilingual files and did not change.
- 22: hearing-impaired English files are not passed over as the reference, only cleaned when merging. Preferring a plain file moved Breaking Bad S01E01's timing by 0.33 s, and which one matches the video is unknown. Plain files have 0 to 0.3% tagged cues and hearing-impaired ones 9 to 18% (measured on 16 files), if this is wanted later. Files with only the foreign parts, or only CD 1, are now left out.

**20. A Chinese line spanning two English cues only attaches to one** (src/merge.js:13-30; verified)
The second English cue shows no Chinese. In the first real Shawshank merge, 177 of 1,822 cues were English-only.
Fix: join the English cues the Chinese line covers (capped by length). Risk: medium; changes every merged title, so compare before and after on a few real titles.

**21. Unmatched Chinese cues overlap English cues in time** (src/merge.js:25-36; verified)
Players stack them in unpredictable order.
Fix: attach on any real overlap, otherwise trim. Risk: low.

**22. English reference can be a hearing-impaired file** (src/pipeline.js:181, src/providers/opensubtitles.js:77-89; inferred from output)
"[Woman's Voice]" appeared in the House result. `foreign_parts_only` and multi-CD entries are not excluded either.
Fix: carry those flags, prefer plain files, strip sound tags. Risk: low.

**23. Chinese files containing some English lines duplicate the English** (src/merge.js:26; inferred, not reproduced)
Fix: use only the Chinese lines of a Chinese cue. Risk: low.

**24. Traditional-only results could be converted to Simplified** (optional)
OpenCC is already installed. Risk: low; phrase conversion is not perfect.

**25. Second-timing votes split on rounding** (src/pipeline.js:371; inferred)
1.0 s and 1.1 s count as different timings.
Fix: group within 200 ms. Risk: none.

### E. Security and robustness

Status: 27 is done (size limits; the assrt http links are still plain http). 28 is done (SHA-256 check of the amd64 alass download in the Dockerfile; the ARM build compiles from crates.io and is not covered). 26 is done: stremio-addon-sdk is replaced by src/router.js (same answers on 11 requests and a CORS preflight, compared side by side; `npm audit` now finds 0 vulnerabilities). 29 is left as is (decided).

**26. `npm audit`: 4 high, 2 low, all through `stremio-addon-sdk`** (verified)
ReDoS in its router's `path-to-regexp`; the rest are in its CLI parts. Only token holders can reach it. npm's suggested fix is a major downgrade.
Fix: replace the SDK with about 40 lines of our own routes. Risk: medium. Needs a decision.

**27. No size limits on downloads or archives; assrt links are plain http** (src/http.js:41-44, src/archive.js:19; inferred)
Fix: 30 MB download cap, 5 MB per extracted file. Risk: none.

**28. alass is downloaded in the Docker build without a checksum** (Dockerfile:12; inferred)
Fix: verify a SHA-256. Risk: none.

**29. Minor** (inferred)
`X-Forwarded-Host` is trusted when `PUBLIC_URL` is unset (it is set on the VPS). The OpenSubtitles login token is never refreshed (login is not used).

### F. Maintainability

Status: 30 is done (version read from package.json). 31: the release.js "WEB-DL" part is done ("WEB-DL", "Blu-ray", "WEB-Rip" at the end are no longer a release group). Add-on answers now have tests (test/addon.js: entries, links, second timing, remembered failures, wrong id types; each was broken on purpose once to see a test fail). A search still running when the answer is due is tested too. Jobs, the server routes and anime lookups are covered only by the older mock and robustness tests.

**30. Version lives in three places** (src/addon.js:15, src/config.js:14; verified)
The User-Agent still says v0.3.0. Fix: read it from `package.json`.

**31. No tests for jobs, add-on, server or anime code**
Every Nuvio-facing bug this month was there (v0.7.0 added some jobs tests). Also src/release.js:29 reads "WEB-DL" as release group "dl" (verified, 0.80 false match); it only matters for players that send a file name, which Nuvio does not.

### G. Better language fetching

**32. OpenSubtitles: add Cantonese (`zh-ca`) and a second page when Chinese results are few.** Cantonese is done. A second page is not: Chinese results were 14 (Shawshank) and 1 (House S01E06) of 50 per page, and only one OpenSubtitles file per title is downloaded anyway.

**33. Running-total episode numbers only apply to OpenSubtitles**, not SubDL, assrt or pack file names (src/providers/opensubtitles.js:32-41). v0.7.0 added running totals for pack file names (`pickEpisodeFiles`); SubDL and assrt are left: for The Apothecary Diaries S02E02 (filed as S2E26 on OpenSubtitles) SubDL only has season packs, which are already searched by running total, and assrt has nothing under either number.

**34. Search assrt by Chinese title too.** Wikidata gives it by IMDb ID with no key. Not done: assrt's search found nothing by Chinese title for any of 4 titles (流浪地球, 漂白, 絕地戰警：生死與共, 六人行：當我們又在一起), not even the ones it finds by English title.

**35. New sources with real APIs:** SubSource (free key), Wyzie (key already held), AnimeTosho (official subtitle tracks from anime releases; API details unverified).
Wyzie is done (src/providers/wyzie.js, needs WYZIE_API_KEY): only its "charlie" source, which is the OpenSubtitles.org catalogue without our OpenSubtitles download quota. Its other free sources were checked and left out ("quebec" matched House of the Dragon for House, "oscar" only AI, "xray" only English). The free plan adds an advert cue to every file; it is removed. SubSource is done (src/providers/subsource.js, needs SUBSOURCE_API_KEY). On 7 titles it had Chinese for Inception (10 files, 2 not found elsewhere), The Wandering Earth (4, all the same as OpenSubtitles files), House S01 (1) and Attack on Titan (1), none for Shawshank, Breaking Bad or Friends. Its English files can change which English file becomes the timing reference (the cue-count tiebreak), as any new source can: Inception moved from assrt:612777 to opensubtitles:73741. AnimeTosho is not done: it searches by release name and its subtitle tracks are mostly English.

**36. Chinese-original titles.** Done: they are machine-translated from English too when no Chinese exists (decided 2026-11-15); untested on a real title, since the one Chinese show tried has no subtitle in any language. (Since then, English-original titles with no Chinese anywhere get DeepL / Claude Haiku translation; see README. Chinese-original titles are still open.) No Chinese file exists on any source with an API (verified for two shows). Options: an English-only entry, or AI translation with your own key, cached per title and marked as AI. The second is what MultiSub does and would allow cancelling it, but it reverses the rule that Chinese must be human-made for Chinese titles.

Checked and fine during the review: startup import takes 67 ms, a corrupt 7z does not kill the process, and Nuvio history only uses `tt`, `mal` and `kitsu` IDs, all of which the add-on accepts.

## v0.8

**Streaming service in release matching (v0.8-M2).** 18 Again S01E03 on a TVING WEB-DL had no Chinese, so the English reference was machine-translated and nothing aligned it; the add-on picked the Netflix English (`opensubtitles:10310186`, `18.Again.S01E03.KOREAN.NF.WEB-DL.H265-CM`) because both names said WEB-DL. Measured with alass, the two Korean TV English files (SubDL `18.Again.S01E03.200928.720p_NEXT` and `18.Again.E03.200928.1080p.JTBC.WEB-DL.x264.AAC-Deresisi-VIU`) agree with each other, and the Netflix file differs from them by +5 s at the start, +24 s from 5 to 50 min, +9 s at 55 to 60 min, +4 s at the end. TVING streams the broadcast cut, so TV-timed English fits it (inferred). `releaseMatch` now reads the service from the name (src/release.js `SERVICES`): same timing family +0.2, different known families -0.2, unknown on either side no change. Korean TV is one family (tving, wavve, jtbc, kbs, mbc, sbs, tvn, ocn, ena, next, viu, iqiyi), and inside it HDTV vs WEB-DL counts as a source-family match. Download choice and the English reference both sort on this score.

**Zimuku & SubHD add-on as a source (v0.8-M4).** The owner's add-on (github.com/JinxAgain/stremio-zhsubtitle, stack `zhsubtitle` on the VPS) is a new Chinese source: `ZHSUB_URL`, provider `src/providers/zhsubtitle.js`. From its source: the config segment is optional (base64 JSON with `lang`, `source`, `max_results`, no credentials) and not used; the `filename` extra is only a fallback for titles Cinemeta doesn't know, so it is not sent. Every entry is `lang: "chi"`; its `movieReleaseName` is our title plus tags read from the subtitle's name, ending in `[Chs|Cht|Bilingual Zimuku|SubHD]`, which sets the label language. Its `url` is built from the Host header it sees, so the file is fetched from its `path` on `ZHSUB_URL` instead. Search timeout 20 s (`ZHSUB_TIMEOUT_MS`), not measured: it scrapes two sites, caching results 12 h. Not run on a real title yet (only reachable on the VPS).

## v0.9

**Ambiguous service tags (v0.9-M5).** `next`, `max`, `cr`, `iq`, `ena` count as services only after the year / SxxEyy / Exx / date part of a release name, and not at all without one, so title words like "The Next Karate Kid" or "Mad Max" are not read as services. Other tags count anywhere; scores and families unchanged.

**Episodes matched by the title in the file name (v0.9-M7).** Kitchen Nightmares (US, `tt0983514`) S09E01, file `Kitchen.Nightmares.US.S09E01.Freddys.Steak.House.1080p.DSNP.WEB-DL.DDP5.1.H.264-RAWR`: both lines were another episode. OpenSubtitles' S09E01 is "Road to Super Bowl LIX" (the New Orleans special); its season 9 titles by number are 1 "Road to Super Bowl LIX", 2 "Iberville: The Nightmare Continues", 3 "Voleo's", 4 "Kindred", 5 "3 Southern Girls", 6 "Kings Blu Jam", 7 "Verdict", 8 "Grumpy George", 9 "Leo's", 10 and 11 untitled, and none is Freddy's Steak House: the release uses Disney+ numbering. Cinemeta knows only seasons 1 to 6 of this show. The only Chinese was an AI translation of the same wrong episode, and alass called it in sync because both were the same episode. Owner's decision: match by title, else nothing. `episodeTitleOf` (src/episode.js) reads the words between the episode marker (SxxEyy, 1x05, Exx or a date) and the first quality, source, service, codec or year tag; `episodeTitlesMatch` compares them (lower case, no punctuation, show name and "the", "a", "part" ignored; every word of the shorter title in the longer; empty or show-name-only titles are unknown). OpenSubtitles results carry `feature_details` (title, episode number). In `run` (src/pipeline.js `checkEpisodeTitle`): title known and different → one season search (`seasonEpisodeTitles`, no episode number) → the matching number is searched on every provider, or the job ends with no subtitle and no translation. Unknown titles keep the old choice (lead's pick: no evidence of a mismatch). The season search returns one page (download-count order), so an episode with few subtitles may be missing from it. Real run after the change: "freddys steak house" not found in season 9, no subtitle.

**Untitled episodes found by their dialogue (v0.9-M9).** When no titled number matches, `seasonEpisodeTitles` now reads every page of the season search (up to 5, `total_pages`), and `findByDialogue` (src/pipeline.js) checks the season's untitled numbers: no title (or only the show's name) on OpenSubtitles, or missing from its results below the highest number seen (or Cinemeta's episode count), nearest to the number asked for first. For each, every provider is searched with that number and the most-downloaded human English file is downloaded through the download cache, other sites before OpenSubtitles (quota); at most 3 downloads and 6 searches per job; never translated. `distinctiveWords` (src/episode.js) takes the title's words minus the show's name (anywhere), filler, common English words, numbers and words under 3 letters, stemmed (a trailing "s" off words over 4 letters, so "freddys" counts "Freddy's" and "Freddy"); `wordCounts` counts them in the dialogue. Rule (`dialogueWinner`): with 2+ episodes checked, words found in all of them are dropped; the best must hold at least half of the remaining words (all of them when it is the only one checked), 2+ occurrences in all, and at least twice the count of every other episode checked; otherwise none. Measured on the real files: Kitchen Nightmares S09E10 (`opensubtitles:11963655`) is "Blake's Place" (Blake 61 times as a capitalised word), S09E11 (`opensubtitles:11963658`) is "Simmer Down" (Simmer 17); "steak" 7 and 2, "house" 3 and 8 ("front of the house", "house seasonings"), "freddy" 0 in both. So the generic title words are in every restaurant episode, and the name word decides: hence dropping words found in all candidates and the 2x margin. Real run (`Kitchen.Nightmares.US.S09E01.Freddys.Steak.House...-RAWR`): candidates S09E10 and S09E11 (pages found nothing beyond 11), 2 OpenSubtitles English downloads, no winner, no subtitle. Freddy's Steak House is not in OpenSubtitles' season 9 at all (inferred: perhaps a later season there, or not uploaded yet; not checked). Only this one title calibrated the rule.

**Translated lines never land on the wrong cue (v0.9-M11).** Hell's Kitchen (US, `tt0437005`) S21E01, translated by claude-haiku-5-5 from opensubtitles:7110757 (1,169 cues), owner report 2026-12-18. Seen on the server (lead): numbering in order, but within each 120-line chunk the Chinese drifted ahead of its English, worst near the chunk end, and the last numbers of two chunks came back empty (cues 118-119 and 236-239, 0-based). The model merged sentences running over several cues, split them again and ran out of lines; the old 5% missing check didn't fire (0.7%), and `claudeChunk` mapped answers back by number only. Now the prompt tells the model to translate only the words on each line, even a fragment. Claude returns `{i, en_start, zh}`; `checkAnswer` rejects an answer with a number out of range or out of order, an `en_start` that doesn't start its line, or any line left out, even at the end. A rejected answer is not used at all, since drift can start anywhere before the gap. Such a chunk is asked again once, then in two halves; a half that still fails is left without Chinese, and each step is logged. Not caught: drift that gets back in step before the chunk end, with no line left out and every `en_start` right. Asking for the whole English line back would catch more but costs more output tokens (not done; owner's call). The existing 5% limit still applies: a run that leaves more than 5% of the title empty fails the translation (nothing served, retried later) rather than serving it. DeepL texts are sent with `tag_handling: 'xml'` and a `<x n="k"/>` tag each; a tag missing or out of place makes DeepL count as failed (Claude takes over). The cache key is now `translate:zh-hans:v2:`, so translations made before this check are made again (about 2 cents per episode).

**Long-running anime by absolute episode number (v0.9-M10).** One Piece (`tt0388629`) S23E10, file `One.Piece.S23E10.Episode.1165.1080p.CR.WEB-DL...-Kitsune`: every source returned 0 results for S23E10, as sites file it as episode 1165 (often season 1). Decisions: the retry runs only when the SxxEyy search (after any episode-title correction) returns no results at all from any provider; results that are all unusable after download do not trigger it. The number comes from the release name first (`absoluteEpisodeOf` in src/episode.js: `Episode.N`/`Ep N`, a standalone `E` + 3-4 digits, `- N`, or 3-4 digits right after the show's name; years 19xx/20xx and `1080p`-style resolutions are not numbers), else from `runningTotal`. No retry for season 1 when N equals the episode. The query is `{ season: 1, episode: N, absolute: N }`: SubDL, Wyzie, SubSource and the Zimuku add-on search season 1 episode N unchanged; OpenSubtitles adds an episode-N query with no season (a refusal there is logged and ignored); assrt searches "Title N". The M7/M9 title check is not run on retry results. `episodeOf` now reads up to four-digit episode numbers (not 19xx/20xx for the `Ep N` / `- N` forms), and `pickEpisodeFiles` counts season-1 names (`S01E1165`) as the absolute number for a season 2+ video. Not in scope: Kitsu/MAL mapping gaps (item 16).

**Exact-match subtitles by video hash (v0.9-M3).** Stremio and Nuvio send `videoHash` (the OpenSubtitles movie hash of the file being played, 16 hex digits) and `videoSize` in the request extras when they know them; per `lead/nuvio/2026-12-17.md` they are percent-encoded and may be missing on the first request. `videoFile` (src/addon.js) reads them (malformed values ignored) and they ride with the job to `run`; the job key stays id + file name, so a hash that turns up on a later request joins the running search or the saved result, and is only logged (`video hash ... arrived after the search started`); no rebuild for it (owner's scope). Owner's rule: the hash is a preference only and must never reduce what is found. Real API check (2026-12-18, Shawshank `imdb_id=111161`, English, no downloads): 148 results without `moviehash`, `total_count` 50 with a hash that matches nothing (none marked). So adding it changes the results, and the normal searches go without it: one extra search (same id/episode, all five languages, plus `moviehash`) runs alongside, and only its results marked `moviehash_match` are used, marking the normal result of the same id or added if missing (src/providers/opensubtitles.js, `moviehashMatch`). If that search fails, it is logged and the normal results stand. A hash-matched file gets release score 1 (`video hash match`), is downloaded first in its provider/language group (caps unchanged), and on equal scores goes before a name match, for both the Chinese choice and the English reference (src/pipeline.js `releaseOf`, `hashFirst`). Logged as `hash match: opensubtitles:<id>`. Not run on a real request yet: the CLI has no video hash, so the lead checks the server log after deploy. Which 50 of the 148 the hash search returned, and in what order, was not compared.

**Next episode prepared ahead (v0.9-M4).** When a real request finishes an episode with a result, or lists / serves a saved one, `prefetchNext` (src/jobs.js) searches the next episode (`nextEpisodeOf`, src/episode.js: next in the season, else episode 1 of the next season, by Cinemeta's episodes per season, looked up again with `seriesMeta`; nothing when Cinemeta does not know the season). Results are keyed by release file name, so the next one's is guessed by swapping the episode number in this one's (`nextEpisodeFilename`; lead decision, option A of builder-15's question: no name when this one had none, no single SxxEyy / NxNN for this episode, or an episode title in it, since the next file's title would differ). Matching rules unchanged: a request whose file name differs from the guess takes the normal path. Cost rule (lead): `translate: false`, and a `would-translate` or failed prefetch saves nothing, not even a failure note (an episode not yet aired must not be blocked for 6 hours). One at a time; it waits until no real job is running or waiting and takes no job slot; a real request for the episode being prefetched waits for it and then uses its result or runs normally. Prefetches never start prefetches. `PREFETCH_NEXT_EPISODE=false` turns it off. Not handled: a real job that never ends keeps the prefetch waiting (HTTP and alass timeouts should prevent that); Cinemeta's list may include unaired episodes (their prefetch finds nothing and saves nothing, at the cost of a search).

**Weekly problem report (v0.9-M12).** `src/report.js`. Each finished job (and background rebuild, including a failed rebuild that keeps the saved file) appends a record to `logs/jobs.jsonl`; housekeeping drops records older than 8 weeks and, 7 days after the first tick or the last report (state in `logs/report-state.json`), writes `logs/report-<date>.md` and `.json`. Served at `/<token>/report` and `/report.json`, token replaced by `***` if it ever appears. Builder choices: `title-mismatch` is read from the pipeline's log line `episode title "..." not found in season` (the pipeline throws the same NO_SUBTITLES error as "nothing exists" and `src/pipeline.js` was out of bounds); the show name comes from its `Episode: <title> (` / `Movie:` line. "Alt timing used" means the result offered an alternative timing (`altShiftMs`), not that the viewer picked it. The empty-Chinese check counts output cues with no CJK character and applies to every outcome, so merged files whose Chinese source skips lines (songs, signs) may trip it often; watch the first reports. `chinese-only` counts as a problem (no English line). A NO_SUBTITLES with `transient` set is recorded as `nothing` with the warning "some searches or downloads failed". One line per title and file: the latest record of the week.
