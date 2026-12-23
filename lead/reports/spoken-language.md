# Chinese that follows the spoken language: measurements (v0.14-M5)

2026-12-23. **Result: the sign does not separate the two kinds. No code changed.**

## Why
- On the case itself it fails. The Legend's file with the English order (`18f136`, 1,104 lines, taken to be opensubtitles 5663214 from the line count) scores at chance against the 104-minute English, whose order it follows: 28% against 23%. Its timing looks to be made independently (starts differ by up to about 2 s either way).
- High agreement with English starts shows where a file's **timing** came from, not which audio it follows. All three Chinese files for House (English audio) score 100%, and Mandarin files for Inception (English audio) 71 to 86%.
- The cache holds no pair to compare. No HK film there has one file known to follow Cantonese and one known to follow the Mandarin dub. The 1,487-line Legend file is not in the cache. The Legend has one translation (in Traditional and Simplified). Infernal Affairs has several files with 95 to 100% the same wording.
- Cantonese-only characters do not help for the HK files: 0 lines in all of them.

## Method
- 24 cache folders, identified by reading a few lines: The Wandering Earth (5, no English), The Legend (4), Infernal Affairs (6, one Vietnamese), Inception (4), House (4), Breaking Bad (1, no English). Files below are named by the first 6 characters of the cache folder (`/1` = `1.bin`).
- Decoded with `src/encoding.js`, parsed with `src/subtitle.js`, bracketed sound tags and speaker labels removed, aligned with `src/align.js` and alass.
- **start / end**: share of Chinese cues starting / ending within 250 ms of an English cue start / end.
- **1:1**: share of Chinese cues overlapping (over 30% of the shorter) exactly one English cue that no other Chinese cue overlaps.
- **local**: as start, with each 5-minute window free to move by up to 1 s, so a small alignment error does not count against a file.
- **chance**: local, with the Chinese moved 37 s first.

## Numbers (percent)
| Film | English | Chinese | Lines | start | end | 1:1 | local | chance |
|---|---|---|---|---|---|---|---|---|
| The Legend (HK) | 4640c1 | 18f136 | 1104 | 27 | 31 | 54 | 40 | 21 |
| The Legend (HK) | cbb55a | 18f136 | 1104 | 21 | 22 | 44 | 28 | 23 |
| Infernal Affairs (HK) | 40fe07 | a1ea65 | 1036 | 87 | 84 | 92 | 94 | 17 |
| Infernal Affairs (HK) | 40fe07 | db4989 | 1033 | 95 | 93 | 93 | 96 | 17 |
| Infernal Affairs (HK) | 40fe07 | ed5834 | 942 | 71 | 63 | 74 | 81 | 16 |
| Infernal Affairs (HK) | 2f3c0b | a1ea65 | 1036 | 87 | 86 | 99 | 95 | 17 |
| Infernal Affairs (HK) | 2f3c0b | db4989 | 1033 | 99 | 99 | 99 | 99 | 17 |
| Infernal Affairs (HK) | 2f3c0b | ed5834 | 942 | 81 | 71 | 77 | 85 | 16 |
| Inception (control) | 565836/1 | 565836/0 | 1846 | 61 | 41 | 63 | 71 | 17 |
| Inception (control) | 565836/1 | 55b30c | 1704 | 40 | 40 | 57 | 67 | 17 |
| Inception (control) | 565836/1 | 7fb052 | 1620 | 83 | 69 | 80 | 86 | 17 |
| Inception (control) | 565836/1 | bda64e | 1788 | 64 | 40 | 67 | 73 | 17 |
| House S01 (control) | d1d145 | 2cd3b2 | 628 | 100 | 100 | 100 | 100 | 19 |
| House S01 (control) | d1d145 | 4f1ba8 | 626 | 100 | 100 | 100 | 100 | 19 |
| House S01 (control) | d1d145 | 6a847c | 626 | 100 | 100 | 100 | 100 | 19 |

- `2f3c0b` is a bilingual file; its own Chinese against its own English is left out (same timing by construction).
- The Legend, 78 to 87 minutes only (local): 60% against `4640c1`, 22% against `cbb55a`.
- alass calls `18f136` against `cbb55a` drift that it cannot correct over the whole film. Around the case the lines still sit within a few seconds of their English.

## Cantonese-only characters
- List: the single-character class in `CANTO_FEATURE_RE` (68 characters) of `cantonesedetect` 1.1.2 (PyPI, MIT, CanCLID). Read from the package for this measurement; nothing added to the repository.
- Of 19 Chinese or bilingual files, only one has any: an Inception file (`55b30c`), in 24% of its lines. The HK films' files have none.
- So the list finds **written** Cantonese. It says nothing about standard written Chinese that follows Cantonese speech.

## What would settle it
1. For at least 3 HK films, two human Chinese files each: one a person has checked against the audio as following Cantonese, one as following the Mandarin dub. Plus the English file.
2. For The Legend first: the 1,487-line file the add-on chose (its id and cached bytes from the server).
3. Even then, the timing sign can only work where the Cantonese-following file was timed from the same source as the English. The one example we have was not.

Until then the "wrong subtitle? try next" entry is the way out for a case like this (not tried on this title).

## Not checked
- Which audio any cached Chinese file follows, beyond the brief's statement about 5663214. No audio was available.
- Film identity and file ids come from content and line counts; the cache folders have no index.
- Signs that need the meaning of the text (for example the order of content against the English) were not tried.
