# Asian-title regression check, 23 December 2026

One live comparison on baseline `5b6c1d0` exited `0` across the five existing films and three added episodes. The run used ALASS and supplied no target release or video file. Machine translation was disabled. Four download-error details containing potentially private strings were redacted from the snapshot. The full log is stored locally outside the repo.

Cinemeta series search confirmed **Summer Strike** (2022, `tt23788642`), **Rain or Shine** (2017, `tt7521898`, also listed as **Just Between Lovers**), and **The Graham Norton Show** (2007, `tt0924651`). Cinemeta episode metadata confirmed both drama premieres and Graham Norton S30E12, aired 6 January 2023.

Scores are the pipeline's Chinese-candidate scores. “Without Chinese” counts delivered cues with zero Han characters and uses the delivered cue count as the denominator. In `would-translate` mode only the English reference count is available. No selected Chinese file carried an AI/MT marker. Subtitle content, episode identity, and timing against playback were unverified.

## Added episodes

### Summer Strike (2022), S01E01

- **Merged, score 240.** Chinese `1 viu cht.srt` (`opensubtitles:11133871`). English `Summer.Strike.S01E01.KOREAN.WEB-DL.NF.en.srt` (`opensubtitles:8037193`).
- **496 cues, 43 without Chinese (8.67%).** The Traditional Chinese input was converted to Simplified for output. The VIU and Netflix names suggest different releases. ALASS measured a median offset of −5.31 s, and another file supported a +5.30 s alternative timing. Three other candidates failed timing alignment, which suggests a different cut or title. The correct offset for playback remains unverified.
- **Failures.** No search or download failures.

### Rain or Shine (Just Between Lovers, 2017), S01E01

- **Would translate.** No Chinese file or score. English `Rain.or.Shine.S01E01.1080p.NF.WEB-DL.DD+2.0.H.264-Rick-Grimes.srt` (`opensubtitles:8217534`).
- **730 English reference cues.** No output cues, so Chinese coverage is unavailable. The two retained candidates were both English. No usable human Chinese was found in this run. There was no Chinese timing or script to assess.
- **Failures.** No search or download failures.

### The Graham Norton Show (2007), S30E12

- **None.** No chosen Chinese or English file, score, or output cues. Chinese coverage is unavailable.
- **Failures.** All six sources returned zero results. There were no search or download failures. No human Chinese was found, and there was no file to assess for cut, episode, timing, or script.

## Existing films

### Kung Fu Hustle

- **Bilingual, score 1338.** Both languages came from `Kung.Fu.Hustle.2004.1080p.BluRay.H264.srt` (`opensubtitles:9379662`). Timing reference `Kung.Fu.Hustle.2004.720p.BluRay.DTS.x264-ESiR.ENG.srt` (`opensubtitles:1165809`).
- **562 cues, 2 without Chinese (0.36%).** Simplified. The pipeline retimed the bilingual file to the reference after measuring a 0.38 s median offset. No wrong-cut flag on the selected file.
- **Failures.** One assrt download failed. No search failures.

### Shaolin Soccer

- **Merged, score 349.** Chinese `Shaolin Soccer (2001).zh.srt` (`subdl:293857-1844098`). English `Shaolin Soccer (2001)-720 Blu-ray.srt` (`opensubtitles:183429`).
- **986 cues, 1 without Chinese (0.10%).** Simplified. The pair measured in sync with a −0.09 s median shift, with a −1.60 s alternative timing supported by one other file. The first delivered cue was at about 2:31. Opening coverage and the video cut were unverified.
- **Failures.** One assrt download failed. No search failures.

### Fong Sai-yuk (The Legend)

- **Would translate.** No Chinese file or score. English `Fong Sai Yuk.srt` (`opensubtitles:4399517`).
- **1,646 English reference cues.** No output cues, so Chinese coverage is unavailable. Two Chinese candidates failed timing alignment, which suggests a different cut or title. No usable human Chinese was selected.
- **Failures.** No search or download failures.

### Drunken Master II (The Legend of Drunken Master)

- **Bilingual, score 1320.** Both languages came from `The.Legend.Of.Drunken.Master.1994.1080p.BluRay.H264.AAC-RARBG.srt` (`opensubtitles:9384667`). Timing reference `Jackie Chans The Legend Of Drunken Master - eng.srt` (`opensubtitles:1164271`).
- **1,372 cues, 2 without Chinese (0.15%).** Simplified. The pipeline retimed the bilingual file after measuring a 0.27 s median offset. The reference had 1,869 cues. The difference warrants checking coverage or how the two files split dialogue. The cut was unverified.
- **Failures.** No search or download failures.

### Infernal Affairs

- **Bilingual, score 1339.** Both languages came from `无间道I.Infernal.Affairs.I.2002.Bluray.x264.aac.2Audio.720p.CHD.srt` (`opensubtitles:217375`). Timing reference `Infernal.Affairs.2002.BluRay.720P.x264.DTS-WiKi.eng.srt` (`opensubtitles:215866`).
- **1,051 cues, 16 without Chinese (1.52%).** Simplified. The bilingual file was retimed after a −0.61 s median shift. Three other files supported a +0.60 s alternative timing. The pipeline rejected a candidate named for *Infernal Affairs II* after a timing mismatch.
- **Failures.** Two SubDL downloads failed. No search failures.
