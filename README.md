# stremio-bilingual-subs

A Stremio subtitle add-on (the add-on protocol served with Express) that serves
**Chinese + English two-line subtitles**.

For a movie it finds an existing bilingual file, or merges the best Chinese
and English ones into a single UTF-8 SRT: Chinese on line 1, English on line 2.
It runs as a Stremio add-on (milestone 2), and there's a CLI for testing
single movies (milestone 1).

## Setup

Requires Node 18+ (uses built-in `fetch`). Everything else lives inside this
folder. Nothing is installed system-wide.

```bash
npm install
cp .env.example .env    # then fill in keys
```

| Variable | Needed for |
|---|---|
| `OPENSUBTITLES_API_KEY` | OpenSubtitles REST API (search + download) |
| `OPENSUBTITLES_USERNAME` / `_PASSWORD` | optional, raises the daily download quota |
| `SUBDL_API_KEY` | SubDL |
| `ASSRT_TOKEN` | assrt.net |
| `WYZIE_API_KEY` | sub.wyzie.io (optional; free plan: 1,000 requests a day) |
| `SUBSOURCE_API_KEY` | api.subsource.net (optional) |
| `ZHSUB_URL` | the owner's Zimuku & SubHD Stremio add-on, base URL without a trailing slash (optional; on the VPS `http://stremio-zhsubtitle:7000`). Chinese only, no key |
| `ZHSUB_TIMEOUT_MS` | how long its search may take (default 45000; it scrapes two sites, an uncached list took 23 s on the VPS) |
| `ZHSUB_DOWNLOAD_TIMEOUT_MS` | how long one of its files may take (default 90000; an uncached Zimuku file took 45 s) |
| `NEXT_ENTRY` | `false` leaves out the "(wrong subtitle? try next)" entry, which serves the second best subtitle (default on) |
| `LARGE_CHINESE` | `false` leaves out the "(large Chinese)" entry, the same subtitle as ASS with the Chinese line 1.6 times the English one (default on) |
| `SUB_HOLD_MS` | how long one try of a link in Nuvio's TV app waits for the subtitle (default 22000; the app gives up at 25 s and tries 3 times) |
| `SEARCH_GRACE_MS`, `DOWNLOAD_GRACE_MS` | how much longer a viewer's search waits for its slowest site, and its slowest downloads, once enough is there (default 6000 each) |
| `EASY_READING` | `false` keeps the exact times of the source files; on by default, lines too short to read stay on screen into the free time after them and tiny gaps are closed |
| `SOUND_TAGS` | `false` removes hearing-impaired text (`[door slams]`, `(laughs)`, `JOHN:`) from the English line of merged subtitles (default: kept; a cue with only a sound description shows without Chinese) |
| `FILL_GAPS` | `false` leaves English lines the Chinese file skips without Chinese (default: filled from another human Chinese file of the same video, when both files agree). Where the chosen file misses a whole stretch (CD1/CD2, a half file, a skipped scene), another human file fills it when its timing fits the English and there is further evidence that it is the same film |
| `CLEAN_LINES` | `false` keeps adverts, translator credits and text mistakes as they are in the files (default: removed or repaired) |
| `ENTRY_TRADITIONAL`, `ENTRY_PINYIN`, `ENTRY_JYUTPING` | `true` adds that entry to the list (default: off) |
| `IDIOM_NOTES` | `true` adds the meaning of a four-character idiom in the pinyin and Jyutping entries (default: off) |
| `CONSISTENT_NAMES` | `false` turns off giving each character one Chinese name across a show's episodes (default on; needs `ANTHROPIC_API_KEY`) |
| `SAME_SOURCE` | `false` turns off keeping the same subtitle source through a season (default on) |
| `AIOSTREAMS_URL` | optional: your AIOStreams add-on link, asked for the real release name of a scrambled file and for the copy being played, whose own subtitle times are used to check the timing. Easier on the settings page, which tests it. Keep it private; it is never logged or shown |
| `NOTIFY_URL` | optional: one plain-text POST with the title for each better subtitle found. Easier: "Turn on phone alerts" on the settings page, which makes a private ntfy topic. Empty = off. Keep it private; it is never logged |
| `TO_SIMPLIFIED` | `false` keeps a Traditional Chinese result as it is (default: converted to Simplified) |
| `MAX_DOWNLOADS_PER_PROVIDER` | SubDL/assrt downloads per language bucket (default 4) |
| `MAX_OPENSUBTITLES_DOWNLOADS` | OpenSubtitles downloads per language bucket (default 1) |
| `MAX_SUBDL_DOWNLOADS` | SubDL Chinese downloads per title (default 3). SubDL's free plan allows 50 a day, so its English is only fetched when OpenSubtitles has none |
| `ALASS_PATH` | override the bundled alass |
| `CACHE_DIR` | download cache folder (default `cache/`; set empty to disable) |
| `CACHE_MAX_AGE_DAYS` | cached downloads older than this are deleted (default 30) |
| `RESULTS_MAX_AGE_DAYS` | saved subtitles nobody has played for this long are deleted (default 60) |
| `LOG_MAX_BYTES` | `logs/addon.log` is rotated to `addon.log.1` at this size (default 5 MB) |
| `MAX_DOWNLOAD_BYTES` | downloads larger than this are refused (default 30 MB) |
| `MAX_SUBTITLE_BYTES` | files larger than this inside an archive are skipped (default 5 MB) |
| `TRACKS_DIR` | saved Chinese tracks of the Cinema add-on's YouTube dramas (default `<DATA_DIR>/tracks`) |
| `DEEPL_API_KEY` | optional: machine-translate the English when no Chinese subtitle exists (DeepL's free Developer plan: 1,000,000 characters once, not renewed) |
| `ANTHROPIC_API_KEY` | optional: translate with Claude when DeepL's allowance is used up or it fails (or alone, without DeepL) |
| `TRANSLATE_MODEL` | Claude model for translation (default `claude-haiku-5-5`) |
| `TRANSLATE_MONTHLY_LIMIT_USD` | spending cap on translation per calendar month, in US$ (default `2`; `0` = never translate; empty = no limit). The month's spend is kept in `logs/spend.json` |
| `TRANSLATE_SIGNS` | `false` leaves on-screen signs that exist in one language only as they are (default on: translated with Claude, needs `ANTHROPIC_API_KEY`, inside the monthly limit) |
| `TRANSLATE_CHUNK_LINES` | lines per request to Claude, 20 to 120 (default 40). Smaller ones finish sooner, as more run at once |

Any provider without a key is skipped and logged as skipped.

### OpenSubtitles quota

Every OpenSubtitles download counts against a daily limit: 5 without
logging in, or 100 if the API consumer has **Under dev** ticked.

One run downloads at most 6 files from OpenSubtitles: 2 English and 4
Chinese. Chinese subs whose name suggests bilingual (`简体&英文`, `chs-eng`,
`中英`…) go first. The requests for download links run one at a time, because
OpenSubtitles rejects bursts; the files themselves are fetched in parallel.
They are cached in `cache/`, so re-running a movie costs nothing.

### alass

[alass](https://github.com/kaegi/alass) v2.0.0 is used if found at
`tools/alass/alass-cli.exe` (download `alass-windows64.zip` from its releases
and keep only `bin/alass-cli.exe`), on PATH, or at `ALASS_PATH`. If it is
missing, a built-in aligner is used instead. That aligner finds a single offset or
framerate ratio, but it cannot fix drift.

## Running the Stremio add-on

```bash
npm start
```

The server prints its install addresses. Paste one into Stremio or Nuvio
(Add-ons → paste URL):

* **Stremio on this PC:** `http://127.0.0.1:7000/manifest.json`
* **Another device on your home network** (phone, TV): `http://<this PC's IP>:7000/manifest.json`.
  The official Stremio apps only accept plain `http://` for `127.0.0.1`, so
  other devices may need an HTTPS address. Windows asks once whether Node.js
  may accept network connections; allow it on **private** networks.

How it behaves:

* On a subtitle request, the add-on starts the search and waits up to 3 s
  (`ANSWER_WAIT_MS`), or up to 8 s (`ANSWER_WAIT_MOBILE_MS`) for Nuvio's
  Android/iOS app, recognised by a user agent starting `Nuvio/`, `NuvioMobile/`
  or `okhttp/`;
  that app waits 10 s for the list and drops a later answer. The answer goes
  out as soon as the search finishes. A slower search still returns the
  subtitle entry; until it finishes, its file link serves a "being prepared"
  placeholder (that link waits only `SUB_WAIT_MS`, 3 s, as players freeze
  while it is slow). If a finished subtitle for the same title or episode
  exists for another file name (the closest release name, then the newest),
  that one is served instead of the placeholder, with a note every 5 minutes
  that it is temporary and its timing may be off.
* Nuvio's TV app (user agent `Nuvio/` or `NuvioTV/`) loads a subtitle beside the
  playing video, so its links wait until the subtitle is done, translation
  included, for about 70 s in all: select it once and it appears by itself.
  Only after that does it get the temporary subtitle or the placeholder. A
  YouTube drama then shows its Chinese alone, on every player.
* `Chinese-English (wrong subtitle? try next)` is the second best subtitle:
  when it is first selected, the search runs again without the Chinese file
  the main one used (never with machine translation) and the result is saved
  beside it until the main one is rebuilt. With nothing else to offer it says
  so. Each one found is listed in the weekly report.
* A restart does not lose searches: on stop the server waits up to 8 s for
  them, and those still unfinished (noted in `logs/searching.json`) are
  started again on the next start, once, if less than 30 minutes old.
* The first entry, `Chinese-English (large Chinese)`, is the same subtitle as an
  ASS file with a larger Chinese line, for players that honour ASS sizes. On
  Nuvio's TV app it is the second entry, `Chinese-English (smaller English)`,
  since that app takes every size out of an SRT. Picking it reloads the video
  once and greys out the app's own subtitle options. It does not wait for the
  search as the other links there do, so pick it once the subtitle is done.
* **On-screen signs** (a phone screen, a signboard) from ASS subtitles are kept
  apart from the dialogue. The ASS entries draw each at its own spot, smaller
  than the dialogue. SRT has no positions, so there a sign shows only while
  nobody speaks, for at least 0.7 s, and is left out otherwise. Fonts, colours
  and rotation are not kept. A sign shows Chinese above English; one that only
  one file has is translated (`TRANSLATE_SIGNS`).
* A finished subtitle's label says `timing not checked` when it was not compared
  with the video's own subtitle times, and `timing may be off` when the
  comparison did not fit. A subtitle that passed says neither, and is not called
  a guess. YouTube dramas have no such note.
* A search does not wait for the slowest site once a Chinese and an English file
  are there. What was left behind still loads, and the subtitle is built once
  more in the background with everything; the better one is kept.
* Results are saved in `results/` per movie and release filename, so the
  second time is instant. A saved subtitle played again after 7 days is
  rebuilt in the background (after 6 hours if a provider failed while it was
  built); the saved one is served meanwhile.
* The next episode is prepared while this one plays: when an episode's
  subtitle is done (or a saved one is played), the next episode of the season
  (or episode 1 of the next season, by Cinemeta's episode list) is searched in
  the background and saved, so it is ready when it starts. Its release file
  name is guessed from this one's by changing the episode number
  (`Show.S01E04.1080p.WEB-GRP.mkv` -> `Show.S01E05...`); a name with no
  SxxEyy / NxNN number, or with an episode title in it, gives no name. Only
  one such search runs at a time; it starts only when no player's search is
  running and never holds one up, and a prefetch never starts another. It never machine-translates: with no
  Chinese subtitle it saves nothing, and the real request later takes the
  normal path. It does use download quota like a normal search. Log lines
  say "prefetch". `PREFETCH_NEXT_EPISODE=false` turns it off.
* "No Chinese subtitles" is remembered for 6 hours when every search and
  download worked. When something failed on the way (a provider down, a
  download limit reached) it is remembered for 1 minute the first time, and
  for 10 minutes when it fails again within half an hour.
* A Chinese file is dropped when its timing can't be matched to the English
  subtitle, and a bilingual file when its English lines aren't this title's.
  Searches by name bring in files for other titles; these two checks catch them.
* Each entry has a language code and a label. The code is `zho` (Chinese to
  Stremio and to Nuvio's language matching); set `SUBTITLE_LANG` to another
  code (`chi`, `zh-cn`) to change it. The label, the title Nuvio shows, is
  `Chinese-English`, and `Chinese-English (alt timing)` on the
  alternative-timing entry; set `SUBTITLE_LABEL` to change it. A
  `SUBTITLE_LANG` that is not a language code (an older setting such as
  `Chinese-English`) is used as the label, and the code stays `zho`.
* How long a player may keep an answer: a finished list 6 hours; a list
  answered while the search is still running not at all (`no-store`); an
  empty answer until the next retry (1 to 60 minutes); a finished subtitle
  file 1 hour; the "being prepared" placeholder and a temporary subtitle not at all. Nuvio's Android
  app keeps answers on disk for as long as this allows.
* A site that can't be reached is given 6 s. After two failures in a row it
  is skipped for 2 minutes, and for 15 when it still fails after that.
  Searches that ran at the same time count as one failure.
* Once a day the log has one line per app, e.g.
  `stats 24h nuvio-android: 41 ready, 6 pending, 2 empty`: how the subtitle
  lists asked for in the last 24 hours were answered. `ready`: the finished
  subtitle; `pending`: listed while the search still ran, so the player got
  the "being prepared" placeholder; `empty`: a remembered failure. The app
  comes from the user agent: `nuvio-android` (`Nuvio/`, `NuvioMobile/`, `okhttp/`;
  the name is older than `NuvioMobile/`, which iOS sends too),
  `nuvio-ios-or-old` (`ktor-client`), `stremio` (any user agent naming
  Stremio; not yet checked against a real one), `desktop`
  (`Mozilla/5.0 (Windows`, Nuvio's desktop app), `other`. Requests with an
  unreadable id or the wrong type are not counted. The counts are kept in
  `logs/stats.json` (counts only, no titles or addresses), so a restart keeps
  the day. The line comes with the housekeeping pass (every 6 hours), so
  between 24 and 30 hours after the day started; after a long stop the
  "24h" covers the time the server was down too. An extra line shows the
  server month's translation spend, limit and translation count. It says
  `no limit` for an empty limit or `translation off` when the limit is zero.
* A better subtitle is looked for by itself. Once a day, at most 5 titles
  played in the last 30 days that only got a machine translation, or no Chinese
  at all, are searched again (never translating), one at a time and only when
  nothing else runs. It stops for the day at the first quota error. A better
  result replaces the saved one and is listed under "Upgraded" in the weekly
  report.
* On the 1st, `logs/month-<YYYY-MM>.md` (and `.json`) sums up the month before:
  titles built, translation cost, failed searches per source and upgrades. The
  first weekly report of a month ends with it.
* Weekly problem report. Every finished search (and background rebuild)
  adds one line to `logs/jobs.jsonl`: date, id, file name, outcome
  (`merged`, `bilingual`, `translated`, `chinese-only`, `nothing`,
  `title-mismatch`, `failed: <reason>`), the Chinese and English subtitle
  ids, the translation engine, and warning signs (more than 1% of cues
  without Chinese or a run of 2 or more, an alternative timing offered, an
  English reference that matches nothing in the file name). Lines older than
  8 weeks are dropped. Once a week the housekeeping pass writes
  `logs/report-<YYYY-MM-DD>.md` (and `.json`): every title built that week
  that did not end as a clean `merged` or `bilingual` result, or shows a
  warning sign, grouped by show with the reason, then a count per outcome.
  Both formats include translation spend for the server month when the
  report is written. If `logs/spend.json` is unreadable or corrupt, the daily
  stats and weekly report each log the read failure once and omit spend.
  Housekeeping logs one line pointing at the report. The latest report is at
  `PUBLIC_URL/<ADDON_TOKEN>/report` (text) and `.../report.json`
  (`/report` when no token is set). `node bin/report.js` (`--json`) prints
  the report for the last 7 days now. A title played from a saved result
  (no new search) adds no line; it is rebuilt, and recorded, when played
  after a week.

Settings in `.env`: `PORT` (7000), `HOST` (`0.0.0.0`, or `127.0.0.1` for
this PC only), `SUBTITLE_LANG`, `SUBTITLE_LABEL`, `ANSWER_WAIT_MS`,
`ANSWER_WAIT_MOBILE_MS`, `PREFETCH_NEXT_EPISODE` (on; `false` turns off preparing
the next episode).

Movies and TV series are both supported. For an episode, OpenSubtitles and
SubDL are searched by the show's IMDb id plus the season and episode numbers,
and assrt is searched by "<title> SxxEyy". SubDL often only has Chinese as a
whole-season pack or an episode range. Those are downloaded once (and cached
for the other episodes), and only the files named for this episode
(`S01E06`, `1x06`, `第六集`, `EP06`…) are used.

Subtitle files for one title often come in two timing groups. Streaming and
Blu-ray releases are commonly about 1 s apart, and the add-on can't tell which
one your video matches, because Nuvio doesn't send the file name. When the other
Chinese files agree on a constant shift from the chosen output (0.4–15 s), the
add-on lists a second entry: the same subtitle shifted to that timing. Nuvio
labels both the same, so it's simply the second one listed. If the first is
early or late, try the second.

When the file name says nothing about the version (a scrambled usenet name, or
just the title), the labels say "timing is a guess", and an entry "out of sync?
other version" is timed to the next likely version. Once the same title has been
opened under its real release name with nearly the same size, that name is used.
With your AIOStreams link on the settings page, the add-on asks AIOStreams for the
real name of exactly that file, so nothing has to be guessed.

**The video itself is the ruler.** With the same link, the add-on finds the copy
being played and reads the times of the subtitles built into it (a few small
requests to the file's index, no video). Subtitles are chosen, corrected and
checked by those times. A search waits 3 s for them at most; when they come later
and the subtitle was off, it is built once more in the background. Copies without
subtitles inside (most MP4 files) cannot be checked this way and say so in the
label. Once a week the subtitles played in the last 7 days are measured again, and
one phone alert names any that were off and what was done.

**The words inside the video.** When that copy also carries English or Chinese
as text, the add-on reads the lines themselves after the first play, slowly and
only while nothing else runs, and builds the subtitle once more with them. Those
lines fit the video exactly. Chinese goes before the sites' files unless one of
them covers clearly more; English is used beside the video's own Chinese, or when
no downloaded English fits. Pictures (PGS, VobSub) hold no words and are not read.
What was read stays in `logs/builtin` (the last 60 files) and is never published.

**Extra entries (off by default).** Traditional Chinese, or a line of pinyin or
Jyutping above the Chinese. All are ASS with the large Chinese line, made when
the file is asked for; nothing is stored. Jyutping is the Cantonese reading of
the written text, not a Cantonese translation. Idiom meanings come from
[CC-CEDICT](https://cc-cedict.org) (via `cedict-json`), licensed
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), shortened here.

**Character names.** When a title has 3 or more names, Claude is sent up to 150
line pairs (never the whole subtitle) only to list the names and their Chinese
forms, about US$0.001, inside the monthly translation limit. The names are kept
per show in `logs/characters/<imdbId>.json`, and later episodes use the same
form. Delete a show's file to start afresh.

**Same source through a season.** When a Chinese file from the source used for
earlier episodes (same translator tag, or same site and uploader or release
group) is about as good as the best one, it is used, so names, wording and
timing do not jump. It never wins over a better release match, a video hash
match, a human translation or better timing. A source reported as wrong on two
episodes of a season is no longer preferred.

**Timing in Nuvio.** Nuvio's AutoSync only uses subtitle tracks inside the
video file. For videos without them, turn on Settings > Playback > "Sync
subtitles to audio" (off by default, added in the Nuvio 1.1 betas).

Anime catalogs identify titles by Kitsu or MyAnimeList ids, e.g.
`kitsu:48649:1`. These are translated to the IMDb show, season and episode
with the community list [Fribb/anime-lists](https://github.com/Fribb/anime-lists).
The list is downloaded on first use and refreshed weekly. Titles missing from
the list get no entry, and the log says so.

## Status and settings pages

`PUBLIC_URL/<ADDON_TOKEN>/status` shows the last 30 searched titles: what was
used, warnings, lines without Chinese, how the timing was checked (against the
video, against another copy of the same length, not checked, or off by up to so
many seconds) and whether the timing is a guess. **This
one was wrong** records that Chinese file in `logs/verdicts.json` and rebuilds
the title without it, never machine-translating; the old subtitle stays if
nothing else is found. Later builds of the title leave the file out under any
file name. **Undo** brings it back.

`PUBLIC_URL/<ADDON_TOKEN>/settings` switches the entries and text options, and
sets the monthly translation limit (US$ 0 to 20). Changes are saved in
`logs/settings.json` and override the environment until **Reset**. Without
`ADDON_TOKEN` neither page exists.

## Running on a server (Docker)

GitHub Actions (`.github/workflows/docker.yml`) builds
`ghcr.io/<owner>/bilingual-subs:latest` for ARM64 and x86-64 on every push
to `main`.

* **alass:** the x86-64 image downloads the official binary. The ARM64 image
  compiles it from crates.io, using the crate's own 2019 lockfile. If that
  compile ever fails, the image still builds and uses the built-in aligner.
  The startup log's `aligner:` line shows which one is in use.
* **Secrets** go in the server's environment, never in the image (see
  `.dockerignore`).
* **Data:** a `/data` volume holds `cache/`, `results/` and `logs/`.

Server-only settings:

| Variable | Purpose |
|---|---|
| `PUBLIC_URL` | the https address your reverse proxy serves, e.g. `https://subs.example.com` |
| `ADDON_TOKEN` | secret path segment. The add-on only answers under `/<token>/`, so the install URL is `PUBLIC_URL/<token>/manifest.json`. Anyone with that URL can use your API quotas, so keep it private |
| `TZ` | time zone for log timestamps, e.g. `Asia/Singapore` |

`GET /health` returns `ok` without the token. The container health check uses it.

### Dockhand + Pangolin

This setup follows the RedHair self-hosting guide, where apps join the
`pangolin_frontend` network.

1. **Dockhand → Stacks → Create.** Name the stack `bilingual-subs` and paste
   `docker-compose.yml` on the left, with `CHANGE-ME` replaced by your GitHub
   username in lowercase.
2. **Environment panel (right):** add the contents of `.env.example` with your
   keys filled in. Also add:
   * `PUBLIC_URL=https://subs.<your domain>`
   * `ADDON_TOKEN=`, set to a long random string, e.g. from `openssl rand -hex 24`
   * `TZ=Asia/Singapore`, or your own time zone
   * `ZHSUB_URL=http://stremio-zhsubtitle:7000`, to use the Zimuku & SubHD add-on
     (stack `zhsubtitle`, on the same `pangolin_frontend` network)
3. **Deploy.** The logs should show `aligner: /opt/alass/alass-cli`.
4. **Pangolin → Resources → Public → Add Resource:** subdomain `subs`, with
   target `bilingual-subs`, port `7000`, protocol `http`.
5. **Rules on that resource:** add a rule that bypasses auth for the path
   `/<ADDON_TOKEN>/*`. Everything else keeps Pangolin's login.
6. **Install in Nuvio/Stremio:**
   `https://subs.<your domain>/<ADDON_TOKEN>/manifest.json`
7. **Updates:** a merge to main goes live by itself. Actions runs the tests,
   builds the image and moves the `stable` tag; Dockhand's auto-update on this
   one container checks `stable` every 10 minutes; Actions then waits for the
   add-on's self-check at `/<ADDON_TOKEN>/health/deploy` and moves `stable` back
   if it fails. The self-check tries a film (`tt1375666`) and then a TV episode
   (Friends S01E01). The episode fails it only when the add-on itself misbehaves
   (status, list, file or exception), not when nothing is found or a source is
   down. Those two are never machine-translated by the running add-on, and that
   one episode does not prepare the next. It needs the repository secret `HEALTH_URL` (that full address)
   and the variable `AUTO_DEPLOY` set to `true`. To go back by hand, run the
   workflow **Set the live version**. Without all this: push, wait for the
   build, then use the stack's **Redeploy** button with **Pull images** ticked.
8. **Check the deploy:** in the container's terminal (Dockhand → Containers →
   `bilingual-subs` → Terminal) run `node bin/check-deploy.js`. It prints one
   line per check and exits 1 if any fails: the manifest's version equals
   `package.json`; a list request for Inception (`tt1375666`, or the IMDb id
   given as an argument; an episode
   id such as `tt0108778:1:1` is checked as an episode) has the right `lang`, a label and the right
   `Cache-Control`; once that list is finished, its subtitle file is a
   Chinese-English SRT kept for an hour; and the zhsubtitle add-on answers, if
   `ZHSUB_URL` is set. The token is shown as `TOKEN`. If the list is still
   searching, the file check is skipped: run it again a minute later.

## CLI usage

```bash
node bin/fetch-subs.js tt0111161
node bin/fetch-subs.js tt0111161 "The.Shawshank.Redemption.1994.1080p.BluRay.x264-SPARKS.mkv"
node bin/fetch-subs.js tt0111161 -o shawshank.srt --dump dump/
node bin/fetch-subs.js tt0412142:1:6          # House, season 1 episode 6
```

* `-o, --out` sets the output file (default `out/<imdbId>.zh-en.srt`)
* `--dump <dir>` also saves every analysed candidate, decoded to UTF-8 SRT, for inspection

## Before/after check on real titles

`bin/compare-titles.js` runs the pipeline on the titles in `test/real-titles.json` and records, per title, the mode (merged / bilingual / chinese-only / would-translate / none), the chosen Chinese file, the English reference, the cue count, the alternative timing and which sources answered. It never machine-translates: a title that would be translated is recorded as `would-translate` with the English reference it would use.

Run it before merging any milestone that touches scoring, sources, timing or merging: once on main (the baseline), once on the merged result.

```bash
node bin/compare-titles.js                       # downloads allowed; writes lead/regress/<yyyy-mm-dd>.json
node bin/compare-titles.js --offline --compare lead/regress/2026-12-18.json
```

* `--offline` downloads nothing: a file that is not in the download cache is recorded as "not cached" (keeps OpenSubtitles quota). Use the same download cache as the baseline run (`DATA_DIR`, e.g. `DATA_DIR=D:\stremio-bilingual-subs` from a worktree), or the files will not be found.
* `--compare <old.json>` prints only the titles whose choice (mode, chosen file, reference, cue count, alternative timing) differs, old vs new, and exits 1 if any differ. With `--compare` the new snapshot is only written when `--out <file>` is given. `--against <new.json>` compares two saved snapshots without running anything.
* Searches still go to the network, so a newly uploaded file can change a choice; the snapshot's `sources` show which sources answered. assrt (HTTP 509) and SubSource (429) refuse searches that come too fast, and a refused search changes the choice: the tool waits between titles (`--pause <seconds>`, default 15) and runs a title once more after 60 s when a source failed. A difference whose title still had a failed source says so in the `--compare` output: run it again rather than reading it as a change.
* Needs the keys in `.env` and `ALASS_PATH` as for `fetch-subs.js`. `--verbose` prints the pipeline log.

### YouTube dramas (Cinema add-on)

Ids like `huayu-t1358:1:4` come from the owner's Cinema add-on, whose dramas play from official YouTube channels. They get the Chinese from a saved copy of the video's subtitle track, in its own timing. This add-on never contacts YouTube. English comes from a subtitle site when a human-made file fits the track, else it is machine-translated from the Chinese (marked `[Machine-translated English]`, within the monthly limit, about 3 US cents for a 45-minute episode with Claude Haiku: estimated, not yet measured). If neither works, the Chinese is shown alone and the next play after 6 hours tries again. Episodes without a saved track get no entry: most of them have Chinese in the picture.

Import: `node bin/import-tracks.js tracks.json.gz --dry`, then without `--dry`. Importing again replaces episodes that have cues and keeps the rest.

## How it works

1. **Search** OpenSubtitles (`en`, `zh-cn`, `zh-tw`, `zh-ca`, `ze`), SubDL (`EN`, `ZH`, `ZH_BG`),
   assrt, Wyzie, SubSource (each when its key is set) and the Zimuku & SubHD add-on (when `ZHSUB_URL` is set) in parallel. SubSource is searched by IMDb id, then per language (`chinese_bg_code`, `big_5_code`, `english`). assrt can't
   search by IMDb ID, so it searches by the title from Stremio's Cinemeta. Hits
   whose name has a different year are dropped. Wyzie's free plan serves the
   OpenSubtitles.org catalogue without using OpenSubtitles download quota; its
   free-plan advert line is removed from every file, and its own AI
   translations are not used. The Zimuku & SubHD add-on is asked like a player
   would (`/subtitles/movie/<id>.json`, `/subtitles/series/<id>:<s>:<e>.json`);
   its Chinese entries are downloaded from its own `path` on `ZHSUB_URL`.
   * **Episode title check.** A release name may carry the episode title after
     its number (`Kitchen.Nightmares.US.S09E01.Freddys.Steak.House.1080p...`),
     and a streaming service may number a season differently from
     OpenSubtitles. When OpenSubtitles' title for the number asked for is known
     and is another episode, the whole season is searched on OpenSubtitles
     for the title (every page of results, up to 5). Found: every provider is
     searched again with that episode number. Not found under any title: the
     season's untitled numbers (no title, or not in the results), nearest
     first, are checked by their dialogue: one English subtitle each (other
     sites before OpenSubtitles, at most 3 downloads, never translated) is
     searched for the title's distinctive words (no show name, common words
     or numbers; "Freddy's Steak House" -> freddy, steak, house). One episode
     clearly ahead (rule in NOTES.md, v0.9-M9) is used like a titled match.
     Otherwise: no subtitle at all (no machine translation either), as
     anything found would be another episode's.
     Titles are compared in lower case without punctuation, ignoring the
     show's name and "the", "a", "part"; they match when every word of the
     shorter is in the longer. When the name has no title, or OpenSubtitles
     has none (or only the show's name) for the number, nothing changes.
   * **Absolute episode numbers.** Long-running anime (One Piece, Detective
     Conan, Naruto Shippuden) are filed by absolute episode number, often as
     season 1. When the SxxEyy search returns no results at all from any
     source, the number is taken from the release name (`Episode.1165`,
     `E1165`, `- 1165`, or a 3-4 digit number right after the show's name;
     `One.Piece.S23E10.Episode.1165...` gives 1165), else from the running
     total of Cinemeta's season lengths, and every provider is searched again
     as season 1 episode N (log: `absolute episode N: retrying`). OpenSubtitles
     also asks for episode N with no season; assrt searches "Title N". The
     episode title check does not run on these results. Downloaded files
     named `S01E1165` or `- 1165` count as this episode.

   * **Video hash.** Stremio and Nuvio send the played file's OpenSubtitles
     hash (`videoHash`) and size (`videoSize`) with the request when they know
     them (not always on the first request). OpenSubtitles gets one extra
     search with the hash (`moviehash`); the normal searches stay as they
     are, because the hash changes what a search returns. Only files it marks
     as made for that exact video (`moviehash_match`) are taken from it, so
     the hash never removes a file. Such a file counts as a perfect release
     match: it beats any release-name score, as the Chinese choice and as the
     English reference, and is logged as `hash match: opensubtitles:<id>`.
     Saved results stay keyed by id and file name, so a hash that arrives on a
     later request starts no new search and does not rebuild a saved result.
2. **AI / machine-translation policy.** First the film's original language is
   decided from the first country Cinemeta lists. China, Hong Kong, Taiwan or
   Macau means Chinese; anything else means English/other.
   * The original-language side must be human-made. Any AI or machine-
     translated (AI/MT) sub on that side is discarded:
     - Chinese film: AI Chinese is discarded; AI English is allowed.
     - Any other film: AI English is discarded; AI Chinese is allowed.
   * The allowed AI/MT side is used only as a last resort. These subs are
     downloaded only when no human-made sub for that side turns up, and they
     score below every human-made file.
   * If no Chinese sub exists at all (not even an allowed AI one), the English
     sub found by IMDb id is machine-translated. This includes Chinese-original
     titles, where the Chinese will not be the spoken words. It is done
     when `DEEPL_API_KEY` or `ANTHROPIC_API_KEY` is set: DeepL first, Claude
     (`TRANSLATE_MODEL`) when DeepL's allowance is used up or it
     fails. DeepL's remaining allowance is checked first, so a translation is
     never left half done. Every translated line is checked to belong to its
     own cue: DeepL texts carry a numbered tag that must come back in order
     (otherwise DeepL counts as failed), and Claude returns each line's first
     English words (`en_start`) with its number, and is told to keep a
     sentence that runs over several cues split as it is. Before the chunks,
     one Claude request reads the whole episode and writes show notes: a short
     summary, how people speak, and one fixed Chinese form for each name and
     recurring term. Every chunk (120 lines, 5 at a time, `max_tokens` 16,000)
     gets these notes, so names come out the same in every chunk; if the notes
     request fails, the chunks go without them. A Claude chunk with
     a line left out (even at its end), reordered or mismatched is asked
     again once, then in two halves; a chunk that stops at `max_tokens` goes
     straight to the halves. A half that still fails is left without
     Chinese, never shifted onto the wrong cue. The result starts with a 【机器翻译】 line, is
     cached per English file (translated once, with its show notes), and is rebuilt every 6 hours
     like a degraded result, so a human Chinese sub replaces it once uploaded.
     Each translation's cost is counted from the usage the API reports
     (Claude tokens, DeepL characters; prices in `src/config.js`) and added
     to the month's total in `logs/spend.json`, which starts again at 0 each
     calendar month (server time), the show notes request included. Before translating, a rough estimate is
     checked: if it would take the month past `TRANSLATE_MONTHLY_LIMIT_USD`,
     nothing is translated, the job ends as "no Chinese found", and the
     subtitle list shows one entry labelled "Chinese-English: monthly
     translation limit reached". A cached translation is still served.

   A sub counts as AI/MT if OpenSubtitles flags it (`ai_translated` /
   `machine_translated`), or if its name, comment or credit lines say so
   (`机翻`, `AI翻译`, `machine translated`, …).
3. **Download.** For each provider and language bucket, the best release
   matches are downloaded first, then the most popular.
4. **Decode.** zip, rar and 7z archives are unpacked; 7z goes through 7-Zip
   compiled to WASM. The encoding is detected from BOM → UTF-16 heuristic →
   strict UTF-8 → GBK vs Big5. For GBK vs Big5, the bytes are decoded both
   ways and the one that yields more common Chinese characters wins. SRT,
   VTT and ASS/SSA are parsed. ASS lines that share the same timing (a common
   bilingual layout) are folded into one cue. On-screen signs are taken out of
   the cues (`src/signs.js`), and karaoke and drawings are left out.
5. **Detect from content.** The provider's language label is ignored here:
   * language: the share of cues with CJK characters vs English words. If
     ≥40% of cues have both, the file is **bilingual**.
   * Simplified vs Traditional: the Chinese text is run through OpenCC
     `t→s`. If more than 5% of characters change, it is Traditional.
   * duplicates across providers are dropped.
6. **Timing check** against an English reference. The reference is the
   human English file with the best release match. Each Chinese or bilingual
   file is aligned to it with alass, and the result is classified:

   | verdict | meaning | what happens |
   |---|---|---|
   | `in-sync` | already matches | nothing |
   | `offset` | one constant delay and/or a 23.976↔25 fps ratio | corrected automatically |
   | `drift` (corrected) | different parts were off by different amounts, and the re-timed result lines up section by section | corrected, scores lower |
   | `drift` (not correctable) | still out of sync after alignment | bilingual bonus removed |

   For the check, the aligned file is cut into 6 chunks. Each chunk is
   re-matched on its own, and its best shift should be about 0 s.
7. **Score.** The weights make each criterion outrank the ones after it:

   | criterion | points |
   |---|---|
   | already bilingual (unless drift can't be corrected) | 1000 |
   | release match (group, source, resolution, edition) | 0–400 |
   | timing: in-sync 200, offset 100–200 (smaller is better), corrected drift 50 | 0–200 |
   | cue-count completeness vs English reference | 0–100 |
   | Simplified | 50 |
   | AI/MT translated | −3000 |

   The log prints each candidate's breakdown.
8. **Output.**
   * If the top candidate is bilingual, its lines are normalised to Chinese
     first, then English. It is re-timed to the English reference only if
     that reference matches your release at least as well. Otherwise the
     bilingual file might be the one in sync with your video.
   * Otherwise the best Chinese file (already aligned) is merged into the
     English timeline as `中文\nEnglish`.
   * If no English subtitle exists, the Chinese file is written alone.

The alignment only knows "right" relative to the English subtitle. It can't
hear your video. That's why the English reference is picked by release match.

## Tests

```bash
npm test    # three files, no network or keys needed
```

* `test/selftest.js`: parsing, encodings, detection, alignment, merge.
* `test/pipeline.mock.js`: the full pipeline and job handling against stubbed provider APIs.
* `test/robustness.js`: timeouts, retries, the download cache, housekeeping and the server, using a local HTTP server and temp folders.

Run `node test/subtitle-quality.js` for the pull request report. Pass a JSON
output path as the first argument to save case IDs, descriptions and statuses.
The report uses the existing mocked pipeline and the built-in aligner. It
checks episode selection when release and provider episode numbers differ,
correction of a 2.5 s offset between subtitle tracks, and the handling of
missing Chinese when a mocked translation keeps returning incomplete results.
Playback sync, live provider coverage and translation quality require separate
checks. The suite stops at the first failure and marks unreached cases
`not run`. Pull requests get the Markdown job summary and a small JSON artifact.

## Layout

```
Dockerfile               server image (x86-64 / ARM64)
docker-compose.yml       container setup for a VPS
bin/server.js            Stremio add-on server (npm start)
bin/fetch-subs.js        CLI
bin/compare-titles.js    before/after snapshot of the choices for test/real-titles.json
src/addon.js             manifest + subtitles handler
src/router.js            the add-on protocol over HTTP (manifest, /subtitles/...json)
src/jobs.js              background searches, saved results
src/pipeline.js          orchestration, AI policy, logging
src/providers/*.js       opensubtitles, subdl, assrt, wyzie, subsource, zhsubtitle
src/archive.js           zip / rar / 7z extraction
src/cache.js             download cache
src/encoding.js          charset detection → UTF-8
src/subtitle.js          SRT/VTT/ASS parse, SRT write
src/signs.js             on-screen signs: which ASS lines they are, where they go
src/detect.js            language, bilingual, Simplified/Traditional, AI/MT markers
src/release.js           release-name matching
src/align.js             alass wrapper, fallback aligner, timing verdicts
src/ruler.js             finds the copy being played and reads the times of the subtitles inside it
src/mkv.js               reads those times from an MKV's index, without the video
src/mp4.js               reads an MP4's length and speed
src/measure.js           how well a subtitle sits on those times
src/recheck.js           measures once a week what was played, and alerts
src/score.js             scoring weights
src/merge.js             two-line merge
src/translate.js         DeepL / Claude translation when no Chinese exists
src/episode.js           episode ids, episode matching in file names
src/anime.js             Kitsu/MAL id → IMDb show + season
src/housekeeping.js      prunes old downloads and results, rotates the log, logs the daily stats, writes the weekly report
src/stats.js             per-app counts of ready / placeholder / empty lists
src/report.js            per-job records and the weekly problem report
bin/report.js            prints the problem report for the last 7 days
tools/alass/             local alass-cli.exe (not in git; see "alass")
.github/workflows/        image build for GHCR
```

## Known limits (milestone 1)

* The original language is guessed from country, so a Hong Kong film shot in
  English would be treated as Chinese.
* assrt's API was unreachable for about a day (2026-10-25/26), then came
  back with a changed reply format. Search accepts both the documented and the
  new fields. Its per-file download links now refuse with
  402/`noMoneyException`, so whole archives are downloaded instead. assrt
  mostly indexes Chinese releases of films and TV; it has little anime.
* SubDL's language labels are unreliable. A file labeled Big5 Chinese turned
  out to be Arabic. Such files are caught because real Chinese is ~50% common
  characters, and garbled text is ~1%.
* Translation covers only English to Chinese. A title with no English sub
  found by IMDb id still gets nothing.
