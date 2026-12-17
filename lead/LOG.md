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
