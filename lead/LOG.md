# Lead log

- 2026-12-17 · lead · setup · lead/builder roles written in CLAUDE.md (builders local, own worktrees); Nuvio review 20 Oct to 16 Dec in lead/nuvio/2026-12-17.md
- 2026-12-17 · lead · v0.8-M1 · dispatched builder-1 (session local_1ff71676, branch builder/v0.8-M1) · base 1eef4d1
- 2026-12-17 · lead · v0.8-M2 · dispatched builder-2 (session local_43d6dbee, branch builder/v0.8-M2) · base 1eef4d1
- 2026-12-17 · lead · v0.8-M1, v0.8-M2 · both builder sessions failed during setup (app: "setup did not finish"); no worktree or branch was created. Waiting on owner before restarting
- 2026-12-17 · lead · v0.8-M1, v0.8-M2 · restart approved via parent session; app allows a start only on the owner's own words here, so both restarts are proposal cards (task_5bac283c M1, task_fa0d0607 M2) waiting for the owner to start them
- 2026-12-17 · lead · v0.8-M1, v0.8-M2 · cause of setup failure: repository not trusted in Claude Desktop; waiting on owner to click Trust repository
- 2026-12-17 · owner · v0.8-M4 · approved new milestone: "Chinese Subtitles (Zimuku & SubHD)" add-on as a source; runs after M2. Brief pending: manifest URL and network reach unknown
- 2026-12-17 · lead · v0.8-M4 · brief written from Dockhand compose (zhsubtitle: port 7000, network pangolin_frontend, source JinxAgain/stremio-zhsubtitle); dispatch after M2 and M3 merge
- 2026-12-17 · owner · v0.8-M1, v0.8-M2 · repository trusted; original builder sessions restarted (worktrees on builder/v0.8-M1 and builder/v0.8-M2 at 470532b); restart cards withdrawn; builder-1 sent the Nuvio lang-mapping report item
- 2026-12-17 · builder-2 · v0.8-M2 · DONE cbbb218; real titles: 18 Again S01E03 English reference now opensubtitles:6746358 (HDTV-NEXT-VIU) instead of 10310186 (NF); Inception unchanged (opensubtitles:73741)
- 2026-12-17 · lead · v0.8-M2 · merged into main 351223d; npm test exit 0
- 2026-12-17 · builder-1 · v0.8-M1 · DONE 792c3fc; lang zho. Nuvio check: zho shows under "Show Only Preferred Languages" only for a plain Chinese (zh) preference, hidden for zh-CN / zh-TW; zh-CN would match zh and zh-CN. Owner decision pending on the default code
- 2026-12-17 · lead · v0.8-M1 · merged into main fedca6d; npm test exit 0
- 2026-12-17 · lead · v0.8-M3 · dispatched builder-3 (session local_3c3a3558, branch builder/v0.8-M3) · base a92cedc
- 2026-12-17 · lead · v0.8-M1 · owner's Nuvio secondary language is plain Chinese (read by parent session on desktop Nuvio): keep zho, no SUBTITLE_LANG change; phone/TV not checked (synced profile, inferred)
- 2026-12-17 · builder-3 · v0.8-M3 · DONE 476670f; Nuvio/ and okhttp/ wait up to ANSWER_WAIT_MOBILE_MS (8 s); user agent passed via requestContext
- 2026-12-17 · lead · v0.8-M3 · merged into main 831cd3e; npm test exit 0
- 2026-12-17 · lead · v0.8-M4 · dispatched builder-4 (session local_6e24c40b, branch builder/v0.8-M4) · base 4886a19
- 2026-12-17 · builder-4 · v0.8-M4 · DONE a61e559; provider zhsubtitle via ZHSUB_URL, files fetched by relative path on the Docker network; extra setting ZHSUB_TIMEOUT_MS (20 s) accepted by lead
- 2026-12-17 · lead · v0.8-M4 · merged into main b76e031; npm test exit 0. All of v0.8 merged; push and redeploy wait for owner go-ahead
- 2026-12-17 · lead · v0.9 · proposed 11 milestones (v0.9 M1-M6, v0.10 M7-M11) to owner; waiting on which to brief
- 2026-12-17 · lead · v0.8 · deployed: pushed main 778d56c, GitHub Actions "Build image" run 23 succeeded; Dockhand: added ZHSUB_URL=http://stremio-zhsubtitle:7000 to bilingual-subs, Redeploy with Pull images; container healthy (startup line still says v0.7.0: package.json version not bumped)
- 2026-12-17 · lead · v0.8 · server checks: Inception list now lang zho + label, pending list no-store; zhsubtitle manifest reachable from container. 18 Again S01E03 run 1: zhsubtitle found 3 Chinese, 2 SubHD 404 upstream, Zimuku timed out on first download -> machine-translated from opensubtitles:6746358 (~2 cents). Run 2 (Zimuku now cached by the add-on, 65 ms): merged zhsubtitle:zimuku_150457_3 + opensubtitles:6746358 (875 cues)
- 2026-12-17 · lead · v0.8 · follow-up found: zhsubtitle file downloads use the shared timeout, so a first (uncached) Zimuku download times out; ZHSUB_TIMEOUT_MS should cover downloads too
- 2026-12-17 · lead · v0.8 · fix (owner: "Yes, fix it"): zhsubtitle list and file downloads get their own limits (ZHSUB_TIMEOUT_MS 45 s, new ZHSUB_DOWNLOAD_TIMEOUT_MS 90 s; measured on VPS: uncached list 23 s, Zimuku file 45 s); scenario 26 fails without either half; version 0.8.0; npm test exit 0
- 2026-12-17 · lead · v0.8 · deployed be1ae41 (Build image run 24 ok, Redeploy with Pull images). Check: 18 Again S01E05, uncached on the add-on, first run 48 s: Zimuku Chinese downloaded and merged with opensubtitles:7388230 (976 cues), no translation. SubHD files still 404 inside the add-on ("Upstream subtitle download failed")
- 2026-12-17 · lead · template · lessons from v0.8 added to halcyony/project-template (763d154: LESSONS.md, SERVER.md); global rule added to ~/.claude/CLAUDE.md + NOTES.md "Project template" (owner's request)
- 2026-12-17 · lead · v0.9 · owner approved all of v0.9 ("All of v0.9"); briefs M1-M6 written. Order: M1, M2, M5 in parallel; then M3 (after M1); then M4; then M6. M4 cost rule (prefetch never translates) picked by lead
- 2026-12-17 · lead · bug · Kitchen Nightmares US S09E01 (release Freddys.Steak.House, DSNP): wrong episode in both lines. OpenSubtitles (IMDb numbering) files S09E01 as "Road to Super Bowl LIX" (New Orleans); the release uses another numbering. Cinemeta knows only S1-S6. Fix needs a matching-rule decision from the owner
- 2026-12-17 · owner · v0.9-M7 · decided "Match by title, else nothing" for episode-title mismatches; brief written; M7 runs before M1 and M3, alongside M2 and M5
- 2026-12-17 · lead · v0.9-M7 · dispatched builder-5 (local_178c9e4e, builder/v0.9-M7) · base 15a446b
- 2026-12-17 · lead · v0.9-M2 · dispatched builder-6 (local_e39d5789, builder/v0.9-M2) · base 15a446b
- 2026-12-17 · lead · v0.9-M5 · dispatched builder-7 (local_8165e0b6, builder/v0.9-M5) · base 15a446b
- 2026-12-18 · builders 5, 6, 7 · v0.9-M7, M2, M5 · all hit the usage limit. M7: no code yet. M2: WIP edd8074 (checker written, no tests). M5: e4c1a94 committed, its npm test exit 1 was the missing ALASS_PATH in the worktree
- 2026-12-18 · lead · v0.9-M5 · with ALASS_PATH set: worktree npm test exit 0; new test fails with the old release.js (checked); merged into main 0e8e723; npm test exit 0
- 2026-12-18 · lead · v0.9-M7, M2 · asked builder-5 and builder-6 to resume
- 2026-12-18 · builder-6 · v0.9-M2 · DONE 7402307; lead merged into main 164ea8c; npm test exit 0. Checker not yet run on the server (next deploy)
- 2026-12-18 · owner · v0.9 · pre-approved everything the lead suggests for tonight (owner going to bed). Lead plan: start M1 and M6 now; merge and test each; deploy M7 with the others and check Kitchen Nightmares S09E01 on the server; M3 and M4 wait for the owner's morning message (the app only starts sessions on the owner's own words)
- 2026-12-18 · lead · v0.9-M1 · dispatched builder-8 (local_965e0686, builder/v0.9-M1) · base c918821
- 2026-12-18 · lead · v0.9-M6 · dispatched builder-9 (local_e353d910, builder/v0.9-M6) · base c918821
- 2026-12-18 · builder-5 · v0.9-M7 · DONE df5f631; real run: Kitchen Nightmares S09E01 "freddys steak house" not found in season 9 -> no subtitle. Lead merged into main d5fb4fd (NOTES.md v0.9 heading conflict with M5 resolved by keeping both)
- 2026-12-18 · builder-9 · v0.9-M6 · DONE 6bbf039 (stats file in logs/; Stremio UA pattern unverified); lead merged b88cfe5; npm test exit 0
- 2026-12-18 · owner · v0.9 · "just do whatever you need to or suggest a new solution. i just want a seamless subtitle experience"; reported Chinese lines drifting ahead of the English partway through Kitchen Nightmares S09E01. Lead wrote M8 (Chinese drift) and M9 (find untitled episodes by dialogue)
- 2026-12-18 · lead · v0.9-M8 · dispatched builder-10 (local_1f53a30a, builder/v0.9-M8) · base 62e48f5
- 2026-12-18 · lead · v0.9-M9 · dispatched builder-11 (local_40b869b6, builder/v0.9-M9) · base 62e48f5
- 2026-12-18 · lead · v0.9 · pushed main 7744c0d (M2, M5, M6, M7 merged; first push attempt "remote end hung up", retry ok); Build image run 25 started. Redeploy blocked: Pangolin sign-in in front of Dockhand expired after the browser pane restarted; waiting for owner to sign in
- 2026-12-18 · lead · v0.9 · owner signed in to Pangolin; Build image run 25 ok; Dockhand Redeploy (Pull images) done, container restarted on the new image (checkEpisodeTitle present)
- 2026-12-18 · lead · v0.9-M2 · check-deploy on the server: version ok (0.8.0), list ok, zhsubtitle ok, file FAIL "Chinese+English cue false". Cause: checker read only 5 cues; Inception opens with 5 Chinese-only credit cues (1539/1722 cues are zh+en). Fixed 03b186e (reads 100 cues; test fixture opens with credits, failed before the fix, exit 1; after: addon exit 0, npm test exit 0)
- 2026-12-18 · lead · v0.9-M7 · server run Kitchen Nightmares S09E01 (RAWR file name): "freddys steak house" not found in season 9, no subtitle, no translation (as expected)
- 2026-12-18 · lead · v0.9 · watch history review (server logs, 27 titles): One Piece S23E10 "Episode.1165" got 0 results on every source, 6 episodes; wrote v0.9-M10 (absolute episode retry), runs after M9. Other failures: tt38775487 (new 2026 film, nothing anywhere), tt12590266 (Oct 401 download errors, since fixed)
- 2026-12-18 · lead · v0.9-M1/M8/M9 · all three builders stopped mid-turn with no commit (app error); messaged each to resume
- 2026-12-18 · lead · v0.9 · owner asleep; asked for the PC to be shut down when done. Backup Windows scheduled task 'BilingualSubsLeadShutdown' shuts down at 06:00 (60 s warning); lead shuts down earlier if all work ends sooner
- 2026-12-18 · builder-10 · v0.9-M8 · not reproduced: Chinese 10177897 and both English files line up (cue starts within 50 ms; 11963246 only joins some lines), merge against 11963246 pairs all 1088 cues correctly. Findings in the shared notes folder (builder-10-v0.9-M8-findings.md). Lead closed M8 without code; likely cause of the owner's drift is the wrong-episode file plus Nuvio's own Auto Sync (inferred)
- 2026-12-18 · builder-11 · v0.9-M9 · DONE 84028cd; real run: S09E10 is "Blake's Place", S09E11 "Simmer Down", neither mentions Freddy, so still no subtitle (correct). Lead merged 75da8de
- 2026-12-18 · builder-8 · v0.9-M1 · DONE 613849a (baseline lead/regress/2026-12-18.json, made before M7). Lead merged 916fef2; npm test on main with M1+M9 exit 0
- 2026-12-18 · lead · v0.9-M1 · offline compare on merged main: exit 1, 1 diff: Shawshank chosen assrt:611802 -> assrt:692174, ref assrt:612531 -> opensubtitles:4396697 (film, not touched by M7/M9; Assrt answers vary between runs per builder-8; not investigated further)
- 2026-12-18 · lead · v0.9 · Build image run 26 ok; Dockhand Redeploy (Pull images); check-deploy in the container: all checks passed, exit 0 (bin now has compare-titles.js)

## Morning summary 2026-12-18 (lead)
Live on the server (main 574a3ac + this log): v0.9-M1 (compare-titles tool), M2 (deploy check, plus lead fix 03b186e for Chinese-only opening credits), M5 (ambiguous service tags), M6 (daily per-app stats line, first one due 24 to 30 h after start), M7 (episode title match, else nothing), M9 (untitled episodes found by dialogue). check-deploy: all passed.
Kitchen Nightmares S09E01 (Freddy's Steak House): no subtitle now instead of the wrong episode. OpenSubtitles season 9 has no file for it: titled 1 to 9 are other episodes, untitled 10 is "Blake's Place", 11 is "Simmer Down". Nothing more the add-on can do until someone uploads it.
M8 (Chinese drift): not reproduced; files and merge line up exactly. Inferred cause: the wrong-episode file plus Nuvio's own Auto Sync. Closed without code.
Watch history: One Piece got nothing on 6 episodes (sources file it by absolute number, 1165). v0.9-M10 brief ready (lead/briefs/v0.9-M10.md), not started.
Open for the owner:
- Start M10 (One Piece), M3 (videoHash), M4 (prefetch next episode). Order: M10 and M3 can go first; M4 after.
- Shawshank picks a different bilingual Assrt file than the M1 baseline (likely Assrt answer variance, not checked).
- Version is still 0.8.0 on the server; bump to 0.9.0 at v0.9 end.
- Stremio user-agent pattern in M6 stats is unverified until a real Stremio request is seen.
- A fresh lead handover is due (several milestones since the last one).
- 2026-12-18 01:32 · lead · v0.9 · all work done; PC shutdown issued (3 min). Backup task 'BilingualSubsLeadShutdown' (06:00) kept with wake-to-run off; owner may delete it
- 2026-12-18 · owner · v0.9 · drift was Hell's Kitchen (machine-translated Chinese), not Kitchen Nightmares: a few cues with no Chinese, then Chinese a few lines behind, English fine. Lead wrote v0.9-M11 (check translated lines belong to their cue)
- 2026-12-18 · lead · v0.9-M11 · confirmed on server file (results/a570c7277ab8394ec34c.srt, Hell's Kitchen S21E01, claude-haiku-5-5, 1169 cues): empty zh at cues 118-119 and 236-239 (ends of 120-line chunks); within each chunk zh drifts ahead of en, about 3 cues by cue 143. Passed to builder-12
- 2026-12-18 · owner · v0.9 · "start M10 and M3"; run in parallel, lead merges the pipeline overlap
- 2026-12-18 · lead · v0.9-M10 · dispatched builder-13 (local_645a47c2, builder/v0.9-M10) · base ff0bbcd
- 2026-12-18 · lead · v0.9-M3 · dispatched builder-14 (local_1a1507f8, builder/v0.9-M3) · base ff0bbcd
- 2026-12-18 · owner · v0.9-M3 · asked that hash matching never reduce what is found; lead told builder-14: preference only, separate hash search if the API filters, test with a non-matching hash
- 2026-12-18 · owner · v0.9 · "start M4 and the weekly problem report"; translation comparison first ("various comparisons, and their costs too"); spending cap: sure; version bump and lead handover: sure. Lead wrote M12 (weekly report, now), M13 (spend cap, after M11), M14 (translation comparison report, after M11)
- 2026-12-18 · lead · v0.9-M4 · dispatched builder-15 (local_63ea4be6, builder/v0.9-M4) · base baea8db
- 2026-12-18 · lead · v0.9-M12 · dispatched builder-16 (local_868ccc11, builder/v0.9-M12) · base baea8db
- 2026-12-18 · builder-12 · v0.9-M11 · DONE 2e43549 + 9d95f0d (rejects any answer with lines left out, retries whole then halves, prompt keeps cue fragments); lead merged 16887e6
- 2026-12-18 · builder-13 · v0.9-M10 · DONE e24097b; real One Piece run: retry with 1165 found English, SubSource Chinese rejected as not real Chinese, translated (about 2 cents). Lead merged d77e668 (NOTES conflict, kept both); npm test exit 0
- 2026-12-18 · lead · v0.9-M4 · builder-15 asked which filename a prefetch uses; lead chose option A (guess next filename by swapping the episode number)
- 2026-12-18 · owner · v0.9 · "push and deploy when everything's merged"
- 2026-12-18 · lead · v0.9-M13 · dispatched builder-17 (local_2d18c811, builder/v0.9-M13) · base f7dc3c7
- 2026-12-18 · lead · v0.9-M14 · dispatched builder-18 (local_6e9679bb, builder/v0.9-M14) · base f7dc3c7
- 2026-12-18 · lead · v0.9-M3/M4/M12/M13 · merged: M3 5d15a19 (+94356fc leftover NOTES markers removed), M4 eca3654, M12, M13 (conflicts in opensubtitles.js, jobs.js, addon.js, tests, NOTES resolved by keeping both sides; runPipeline(video, filename, log, file, extra, seen)). M13 goal 4 (spend in stats line) left for later. Version 0.9.0. npm test exit 0. Offline compare: only the known Shawshank assrt difference
- 2026-12-18 · lead · v0.9 · Build image run 28 ok; Dockhand Redeploy (Pull images); check-deploy in container: version 0.9.0, all checks passed, exit 0; bin/report.js runs (empty week, records start now)
- 2026-12-18 · builder-18 · v0.9-M14 · DONE b36cc31 (report lead/reports/translation-comparison.md, about US$2.6). Finding: Haiku 5.5 thinking can pass max_tokens 8000 and fail a whole translation; server log shows 8 translations all completed, no 'stopped early' so far. Recommends cap 16000 + PARALLEL 5, then Haiku + show notes (~$0.04/episode). Lead merged b9ec85c; awaiting owner's choice
- 2026-12-18 · owner · v0.9 · chose "Haiku + show notes"; lead wrote v0.9-M15 (cap 16000, fewer parallel, notes request)
- 2026-12-18 · lead · v0.9-M15 · dispatched builder-19 (local_bf58abff, builder/v0.9-M15) · base 4677aa3
- 2026-12-18 · builder-19 · v0.9-M15 · DONE 8c7fe5f (max_tokens 16000, PARALLEL 5, notes request cached with the translation); real run 18 Again S01E03: $0.032, 54 s, 29 names, no chunk at the cap; used 2 unplanned OpenSubtitles downloads (script fixed). Lead merged 6f01cfc; npm test exit 0. Waiting for owner's go-ahead to deploy
- 2026-12-18 · lead · v0.9-M15 · Build image run 30 ok; Dockhand Redeploy (Pull images); check-deploy in container exit 0, version 0.9.0, new translate.js (16000) present

## Handover (2026-12-18, end of v0.9)

State
- main = deployed (Build run 30). v0.9.0 contains M1, M3, M4, M9, M10, M11, M12, M13, M15; M8 closed (not reproduced), M14 was a report only (lead/reports/translation-comparison.md).
- npm test exit 0 on the merged result (ALASS_PATH=D:\stremio-bilingual-subs\tools\alass\alass-cli.exe). Offline compare (bin/compare-titles.js --offline --compare lead/regress/2026-12-18.json): only the known Shawshank assrt difference.
- No builder working. All builder sessions idle; their branches are merged.

Not yet checked in production (do when the owner has watched a few episodes)
- Server log: `hash match` lines (does Nuvio send videoHash?), `prefetch` lines (does the guessed next filename match the player's?), `translation notes: N names`, any `stopped early (max_tokens)`.
- /<token>/report: records started with this deploy; first weekly report about 2026-12-25.
- logs/spend.json after the first translation.

Open items / owner decisions pending
- M13 goal 4 (spend in the daily stats line) was left for later; needs src/stats.js in a brief.
- M14 not tested: show notes with thinking off; DeepL (needs an owner DeepL API Free key).
- Shawshank picks a different Assrt file run to run (likely Assrt variance, not investigated).
- Windows task "BilingualSubsLeadShutdown" (06:00) still exists; owner may delete it.
- Weekly Nuvio report task writes lead/nuvio/<date>.md; turn relevant items into milestones.

Process notes for the next lead
- Dockhand: Stacks row button "Redeploy" (title), popup Pull images ticked by default, then "Deploy". Containers row: button after the logs button opens the terminal, then "Connect"; focus the last .xterm-helper-textarea, type, press Return separately, read the last .xterm-rows. No curl in the container.
- Pangolin sign-in expires when the browser pane restarts; ask the owner to sign in.
- When resolving merge conflicts with awk, use FNR not NR, and grep for conflict markers before committing.
- 2026-12-18 · owner · translation · DeepL: skip (lines go one by one without context); keep Haiku + show notes. No key, no test milestone
- 2026-12-18 · lead · v0.9 · production log since deploy (09:55): one real request, Avengers: Doomsday (movie) from ktor-client at 14:54; extras videoSize + filename, no videoHash; answered placeholder after 3 s (ktor-client gets the 3 s wait, not 8 s); search took 2 min (zhsubtitle download 502), result merged; no later list or /sub fetch logged. No hash match, prefetch, translation or spend yet
- 2026-12-18 · lead · v0.10 · Nuvio report ideas 1, 3, 4, 5 found already done (6 h cache for finished lists, no-store while pending, 8 s wait for Nuvio Android, per-app stats, README audio-sync note); idea 2 done in v0.8-M2. No milestone needed
- 2026-12-18 · owner · v0.10-M1 · go-ahead ("do all"); lead wrote brief (spend in daily stats line and weekly report)
- 2026-12-22 · Codex lead · v0.10-M2 · `quality/v0.10-M2-offline-regression` from `30353f4`: reused three mocked checks for episode selection, subtitle offset and missing Chinese; added PR-only Node 20 summary and JSON, brief and README. No real titles, provider calls, production or main changes.
- 2026-12-22 · Codex lead · v0.10-M2 · `npm ci --offline --no-audit --no-fund` exit 0; credential-free `npm test` with the existing local alass and dotenv pointed away from the repo: exit 1 (localhost bad port in test/addon.js), retry exit 0 on Node 26.13.0.
- 2026-12-22 · Codex lead · v0.10-M2 · `node test/subtitle-quality.js <temp-json>` exit 0 twice, identical Markdown and JSON; injected timing failure exit 1 with per-case status. `node bin/compare-titles.js --compare lead/regress/2026-12-18.json --against lead/regress/2026-12-18.json` exit 0 (10 unchanged). Workflow YAML/settings and `git diff --cached --check` exit 0.
- 2026-12-22 · Codex lead · v0.10-M2 · Local milestone commit only. Hosted PR execution and actual playback unverified. Next decision is whether to authorize a PR and check its first hosted summary and artifact.
- 2026-12-22 | Codex lead | v0.10-M2 | PR #1 at 18bfc1a, run 50852086345 succeeded on Node v20.20.2. Logs and JSON verified all three cases. Rendered summary unavailable.
- 2026-12-22 | Codex lead | Follow-up | Isolated quality/v0.10-offline-followup based on 18bfc1a. Briefs and report template cc98344; offline ffsubsync tool 1b05b37. No changes to the PR branch or main.
- 2026-12-22 | Codex lead | Follow-up | npm ci --offline, npm test, both quality reports and the fake ffsubsync invocation exited 0. Edition reasoning changed with scores preserved.
- 2026-12-22 | Codex lead | Next checkpoint | Reproduce the gradual-drift false fixed verdict with independent synthetic controls before any sync behavior changes. Real media comparison and playback remain pending a lawful local reference.
- 2026-12-22 | Codex lead | 560defa: gradual drift red exit 1, guarded baseline exit 0; true 2.5 s and 52 s offsets recover and cut-step is refused.
- 2026-12-22 | Codex lead | 26a5fe1: SRT duration regression red exit 1, selftest green exit 0. Mock quality report and ffsubsync test also exit 0.
- 2026-12-22 | Codex lead | Next checkpoint: trusted cut metadata and lawful playback controls before hard edition rejection or display-policy changes. Keep PR #1 and main fixed.
- 2026-12-22 | Codex lead | PR #1 review at ad6540d: require 25% more overlap for a distant residual match. Gap regression exited 1 before the fix and 0 after; +52 s and -30 s offsets are accepted, and gradual drift and cut-step remain unfixed.
- 2026-12-22 · weekly Nuvio check · d800aa16 to 333093ab (1.1.0-beta.10) · 4 relevant changes (user agent now NuvioMobile/, not matched by our regex)
- 2026-12-22 · Claude (parent session) · deploy 69f8e21 · before: container bilingual-subs ran image sha256:914cfaaaabb7b72808a93c23640082ff944b9751c4afef4871e35ae1bb5eed8f, revision 30353f4 (built 2026-12-20). Rollback: set image to ghcr.io/halcyony/bilingual-subs:sha-30353f4 in the stack and redeploy
- 2026-12-22 · Claude (parent session) · deploy 69f8e21 · owner approved; Build image run 34 ok; Dockhand Redeploy (Pull images); container 9022fd268335 runs sha256:7365cfc997c8c3ddd46a9fd50a91cc8ae235afae2bf1d93247d3dc0a155a27d0, revision 69f8e21; check-deploy in container: version 0.9.0, list, file, zhsubtitle ok, all checks passed, exit=0. Log: one zhsubtitle download 404 (subhd file), result built from another file
- 2026-12-22 · Claude lead · NuvioMobile UA · owner yes ("Yes, do it"); branch fix/nuvio-mobile-ua e5a0d4e: Nuvio/, NuvioMobile/, okhttp/ get the 8 s phone wait and count as nuvio-android (bucket name kept: renaming would change existing assertions and saved stats keys). New test fails with the old pattern, npm test exit 0. PR #5; Codex review completed with no findings; merged c7758f7; npm test on main exit 0
- 2026-12-22 · Claude lead · deploy c7758f7 · before: sha256:7365cfc997c8c3ddd46a9fd50a91cc8ae235afae2bf1d93247d3dc0a155a27d0 (69f8e21; rollback tag sha-69f8e21). Build image #37 ok; Dockhand Redeploy (Pull images); container 491f03e846ca, sha256:5ee75e24798fef1adc7b213999a21f05da00dd16a9038519c9d6f9be38cd93d8, revision c7758f7; check-deploy exit=0, all checks passed; NuvioMobile present in src/stats.js and src/addon.js; log has no errors. Not checked: a real NuvioMobile/ request. Owner needed 3 times (task yes, two GitHub sign-ins)
- 2026-12-22 · Claude (cloud manager chat) · auto-deploy, repo side · owner yes; PR #4 (plan, cloud lead rules) and PR #6 merged (d426ef7). npm test exit 0 with alass; deploy.sh run against a fake registry and server (good, failed check, unconfirmed rollback, server down); Codex: 2 findings on the plan, both fixed, none on the code. Build image on GitHub: tests, build and image start ok, deploy skipped (AUTO_DEPLOY not set). Live is still c7758f7. Next: server steps in lead/briefs/auto-deploy.md, with the owner. Before AUTO_DEPLOY is set, stop log-only pushes (lead/**) from starting a deploy
- 2026-12-22 · Claude (cloud manager chat) · auto-deploy, server side · owner yes; stack image line :latest to :stable (way back: sha-c7758f7), Dockhand 1.0.39 auto-update on this one container every 10 min, PR #7 merged (f9c640d). Rehearsal, stable moved by hand: f9c640d picked up 21:10, back to d426ef7 21:20, f9c640d again 21:30; self-check passed each time. AUTO_DEPLOY is set, but deploy.sh stops before touching stable until the secret HEALTH_URL exists. Not tested: a deploy and rollback driven by Actions. Dockhand 1.0.39 writes the container's settings, keys included, into its own update log (fixed in 1.0.61)
- 2026-12-22 · Claude (cloud manager chat) · backup sync, long gap in the English file · PRs #8 and #9 closed unmerged after two Codex findings (displaced dialogue called fixed). Stopped by the two-attempts rule; main unchanged
- Next: owner adds HEALTH_URL; then the next code merge is the first automatic deploy: watch its deploy job, then merge PR #10 (rules and README)
- 2026-12-23 · Claude (cloud manager chat) · auto-deploy · first automatic deploy: PR #11 merged (097f124), run 51107715263 green, stable f9c640d to 097f124, live and self-check passed 8 min after the deploy job started. The run before it stopped safely because HEALTH_URL held another add-on's address. PR #10 (rules, README) merged. Not tested: a rollback driven by Actions on the real server. Next: overnight test cases for v0.10-M3 to M5, unmerged until the owner's yes
- 2026-12-23 · Claude (cloud manager chat) · owner yes · PRs #12 (test gaps), #13 (a rebuild never replaces a better subtitle; Codex: one finding, fixed), #14 (wrong cut ranks last) merged as 1d83250; run 51156519738 green, live. Sonnet builders, Opus review. Real titles not run
- 2026-12-23 · Claude (cloud manager chat) · v0.10.0 · owner yes · PR #16 with #15 merged: temporary subtitle from another copy, large Chinese entry (ASS), source failures in the weekly report. Codex: one finding (another episode's dialogue), fixed. npm test exit 0. Not tried in Nuvio or on a TV
- Next, on the PC: `node bin/compare-titles.js --titles lead/regress/titles-asian-2026-12-23.json --out <temp file> --verbose` (never translates; uses download quota). The owner also asked for two lesser-known Korean dramas (Summer Strike and Rain or Shine, episode 1) and an English variety or comedy episode (The Graham Norton Show): look their ids up in Cinemeta first
- 2026-12-23 · Claude (cloud manager chat) · v0.11.0 · owner yes · PR #19 (with #17 and #18) merged as ead7e05; run 51177127287 green, live, self-check passed (about 5 min; the add-on was away for under a minute). "Wrong subtitle, try next" entry, searches survive a restart, sound tags kept in merged files, the self-check also tries Friends S01E01. Codex: 6 findings; 5 fixed, 1 left on purpose (saved files get their tags at the weekly refresh, to spare download quota). npm test exit 0
- Not checked: Nuvio playback of the new entries, real titles, whether a player fetches every listed link early (it would then run "try next" by itself and show complaints nobody made in the weekly report)
- 2026-12-23 · owner · tried the large Chinese entry in Nuvio (normal entry first, translated, then the large one): "looks absolutely perfect". "Try next" not tried yet
- 2026-12-23 · Claude (cloud manager chat) · v0.11.1 · owner yes · PR #20 merged as 5b6c1d0; run 51232874024 green, live, self-check passed. The large Chinese entry comes first; the deploy check finds the plain subtitle by its id. Codex: no findings
- 2026-12-23 · Codex (Paseo on the PC) · real-title check, `lead/reports/asian-titles-2026-12-23.md`: 5 of 8 have human Chinese (Kung Fu Hustle, Shaolin Soccer, Drunken Master II, Infernal Affairs, Summer Strike). Rain or Shine would be translated; The Graham Norton Show S30E12 has no subtitles at any source. Fong Sai-yuk would be translated although two human Chinese files exist: both were rejected on timing. Proposed next: find out why (the chosen English file has 1,646 cues, a lot for this film). Playback not checked
- 2026-12-23 · Codex (Paseo on the PC) · real-title check of The 100, The Expanse and House, S01E01 each: all have human Chinese (0.7%, 0% and 4.7% of cues without it). `lead/regress/2026-12-23-tv.json`
- 2026-12-23 · Claude (cloud manager chat) · v0.11.2 · owner yes · PR #22 merged as 2d6f768; run 51243977902 green, live, self-check passed. When no Chinese file fits the English reference, up to 3 other human English files are tried before translating; the other file may not match the video worse. The Legend (1993) goes from translation to human Chinese (20% of its cues are English only). Codex: 1 finding, fixed. Before and after on 20 real titles, `lead/reports/v0.11.2-before-after.md`: 1 changed, 19 identical. That run was on de1a204; the final rule (b1c8eb8) is stricter and was rechecked on The Legend and the test suite only. Playback not checked
- 2026-12-23 · Claude (cloud manager chat) · v0.11.3 · owner yes · PR #24 merged as 19229c2, live. Large Chinese entry: one font (Microsoft YaHei bold) for all Chinese; the owner's screenshots showed thin characters on Windows. Owner will check it later
- 2026-12-23 · Claude (cloud manager chat) · v0.12.0 · owner yes · PR #26 (with #25) merged as 7513c0c; run 51267350855 green, live, self-check passed. English lines without Chinese are filled from another human Chinese file when both agree in text (`src/fill.js`, NOTES.md). The Legend, Extended Cut: 37 of 181 lines in a read-only trial on the owner's files, before the last rule. 20 real titles: no choice changed, no existing Chinese line changed, 12 filled, 2 wrong; both kinds blocked afterwards, not rerun on the PC. Codex: 1 finding, fixed; final version none
- Known: saved subtitles are not refilled until their weekly refresh. `test/addon.js` "self-check: tries a TV episode" can fail when several copies run at once on a slow machine; it passes alone
- 2026-12-23 · Claude (cloud manager chat) · v0.12.1 · owner yes · PR #27 merged as 1725945; run 51279543183 green, live, self-check passed. Scrambled file names borrow the real release name of the same title when the sizes fit (`src/names.js`, NOTES.md). Codex: no findings. On the server, the saved subtitle of the owner's scrambled Legend copy was replaced by the one made for the real name (owner: in sync); originals in `/data/removed-2026-12-23`. That copy's real name is not in `logs/names.json` yet, so a rebuild (from about 21:14) would guess again
- Open: The Legend, rain scene (1:22:49): timing is right, but the chosen Chinese file orders the lines differently from the Cantonese audio (probably follows the Mandarin dub). opensubtitles 5663214 has Cantonese wording and the English order, with 1,104 lines against 1,487. Owner to decide
- 2026-12-23 · Claude (cloud manager chat) · v0.13.0 · owner yes · PR #28 merged as ca9080f. File names that do not say the version: "timing is a guess" in the labels and a second entry for another version. Codex: 2 findings, both fixed
- 2026-12-23 · Claude (cloud manager chat) · v0.14 · owner chose the ideas and asked for at least 5 builders at once when there is enough work. Dispatched M1 to M5 as builder agents in the manager's session, one worktree each, base this commit
