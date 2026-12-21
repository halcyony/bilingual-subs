# Subtitle quality milestone and report template

Copy the headings below into each brief. Record the baseline before changing code. Use the same fixture IDs, inputs, measurement code and units for the before and after runs.

- **Goal and files**. One observable change and a bounded file list.
- **Cases**. Stable ID, synthetic or already-lawfully-saved input, why the case matters, expected result, and control cases that must stay correct.
- **Before and after**. Record base and candidate SHAs, commands, exit codes and measured values. Mark unavailable data and skipped tools explicitly. Keep fixture text and local paths out of reports intended for sharing.
- **Evidence**. Label deterministic CI, optional local audio comparison, and actual playback separately. A subtitle-to-subtitle agreement does not establish sync with video. Audio speech activity does not establish the correctness of the dialogue or which edition is playing.
- **Review checkpoint**. Inspect failures and controls before changing a matching, sync or display rule. Keep policy choices open where the fixture lacks evidence.

Run the existing hosted report locally with `node test/subtitle-quality.js`. Run the follow-up baselines with `node test/subtitle-quality-baseline.js`. The baseline prints aggregate JSON from fixed synthetic inputs. Kinds returned by the current aligner retain their existing meanings.

## Optional local ffsubsync comparison

```powershell
node bin/compare-ffsubsync.js "local clip.mp4" "original.srt" "alass result.srt"
```

The third argument is optional. Supply an existing ALASS result made from the same original subtitle. The tool runs an already installed ffsubsync and reports median cue start movements in thirds of the original timeline. It compares the two outputs when cue order and text agree with the input. These are changes in subtitle timestamps, not residual audio errors or a playback verdict. If a window has no cues it reports null. If cue correspondence is lost it reports that the result is not comparable.

Use a local audio/video file you are allowed to use. Standard absolute or relative local paths work. The executable writes to a temporary output, which the tool removes, and the report contains counts and timings. The command skips clearly when ffsubsync is unavailable. No package or workflow installs it. See [upstream ffsubsync usage](https://github.com/smacke/ffsubsync#usage).

For a playback review, verify the exact cut and inspect dialogue at the start, middle and end. Record only the verdict and timing measurements. Keep media and actual subtitle content local.
