# YouTube drama tracks, 25 Dec 2026 (v0.18-M5)

The 45 imported files (1,839 episodes, 1,299,533 cues after `trackCues`) were
measured on a copy. No subtitle text from them is in this report.

## What is wrong in them

| Looked for | Found | Done |
|---|---|---|
| Credits, channel notices | none seen (word search, and the lines repeated at the start and end of episodes) | nothing |
| Web addresses | 1 cue, which is dialogue | kept |
| Sound marks | none seen; no music signs. About 1,200 whole-cue brackets: the ones read are songs, messages and readings | kept |
| Theme songs (same line, same place) | none. One show (`huayu-t52110`) opens many episodes with the same 3 short spoken lines (13 to 19 of 30) | kept |
| Stray spaces | runs of 2 to 6 wide spaces between two speakers: 11,576 cues | one wide space |
| Single spaces between Chinese characters | about 118,000 cues: deliberate phrase breaks | kept |
| Half-width punctuation in Chinese | 284,815 marks | full-width |
| Small-form punctuation | 1,388 marks | ordinary full-width |
| Full-width Latin letters and digits | 771 characters | ASCII |
| Over 6 s | 5,489 cues: 3,569 of 6-7 s, 1,131 of 7-8 s, 584 of 8-10 s, 182 of 10-15 s, 23 over 15 s (105 of those over 10 s have under 10 characters) | kept |
| Under 0.3 s | 162 cues | 161 end later (0.5 s, never past the next start) |
| One-character cues | 15,530, ordinary one-word answers | kept |
| Overlaps | 0 | nothing |
| 甚么 after conversion | 56,271 | 什么 |
| 著 meaning 着 after conversion | 11,521 | 着 (著名 and the like stay) |
| Cantonese words (喇, 哋, 唔, 佢 and others) | a few hundred, mostly 喇 | kept: they are words, not a script form |
| Private-use characters (show as boxes, or not at all) | 9, in names or mid-sentence | kept: the right character is unknown |
| Cue of one block glyph | 1 | removed |

In all, 287,625 cues (22%) read differently, 1 is removed and no start moves.

`cleanCues` (`src/clean.js`) is not used for removal: on these tracks the only
cue it removes is the dialogue with the web address. Its line repair
(`repairLine`) is used.

The conversion uses OpenCC's Taiwan-variant converter instead of the plain one.
On the Traditional tracks it differs in: 著 to 着 (11,521), 藉 to 借 (30),
簷 to 檐 (10), 么 to 幺 (10, dice calls), 痺 to 痹 (7), 颚 to 腭 (1).

## 30 patterns changed

`汉` a Chinese character, `A` a Latin letter, `Ａ` a full-width one, `9` a digit,
`␠` a space, `end` the end of the cue. Count in brackets.

1. `汉,␠汉` to full-width (274,226)
2. 3 wide spaces between two lines to one (11,175)
3. `A,␠汉` (6,938)
4. `汉,␠A` (2,239)
5. `汉﹐汉` (1,191)
6. full-width Latin letters to ASCII (581)
7. `汉?end` (492)
8. `汉?␠汉` (259)
9. 2 wide spaces to one (193)
10. `汉,汉` (188)
11. 5 wide spaces to one (186)
12. full-width digits to ASCII (177)
13. cue under 0.3 s held up to 0.5 s (161)
14. `汉﹑汉` (134)
15. `A,汉` (133)
16. `9,␠汉` (67)
17. `汉︰汉` (48)
18. `”,␠汉` (31)
19. `…,␠汉` (31)
20. 4 wide spaces to one (22)
21. `汉,␠␠` (20)
22. `Ａ,␠汉` (20)
23. `",␠汉` (17)
24. `汉,␠“` (17)
25. `汉,␠Ａ` (14)
26. `␠,␠汉` (13)
27. `汉,A` (12)
28. `汉,␠"` (11)
29. `汉︰end` (9)
30. `汉?汉` (7)

Removed: only a cue of one block glyph (1).

## English: IMDb numbers

Cinemeta and Wikidata were refused by the builder's network. The lead looked
these up on imdb.com on 25 Dec 2026 (name, year, cast); they are in
`src/youtube-shows.js`:

| Show id | Name, year | IMDb |
|---|---|---|
| huayu-t3017 | 施公奇案, 2006 | tt9544742 |
| huayu-t41464 | 隔世追凶, 2004 | tt12833836 |
| huayu-t80935 | 射雕英雄传, 1994 | tt10662838 |

Not confirmed, still without a number: huayu-t100430 (2009), t108222 (2000),
t109087 (1988), t109894 (1995), t112038 (1980), t32857 (1989), t7641 (2010),
t8057 (1997), t88635 (2003), t91064 (1991), t94068 (2000), t98326 (1990).
Names are beside them in `src/youtube-shows.js`.

**The 30 numbers already in the files were not checked** (same refusal).

## Not checked

- No real-title run: whether the three new numbers find English that fits.
- Nothing was watched: long cues may or may not linger over silence.
- Results already saved keep the old Chinese until they are made again.
- The import tool's file and the saved tracks are unchanged.
