# Chinese subtitles inside the video (v0.15-M4)

**Conclusion: possible, not worth building.** The add-on never gets the video's address, and reading embedded Chinese *text* means thousands of reads of the video or the whole file. Do nothing here; instead **ask AIOStreams upstream** for one small change (end of page). It helps scrambled files, not embedded tracks.

Read from source (NuvioDesktop `1d282e5`, AIOStreams `00440a1`, NuvioMobile `333093a`). Nothing was run against a real server or video.

## What is there today
- Add-on gets `videoHash`, `videoSize`, `filename`: no address, no track list. Nuvio sends only these three (Desktop and Mobile, `AddonSubtitleLoader.kt`).
- Nuvio shows **one** subtitle at a time: it sets mpv `sid` / `sub-add … select`, never `secondary-sid`, with mpv `config=no`. "Secondary subtitle language" is only a fallback preference. So embedded Chinese + external English cannot be shown together.
- AIOStreams search API (`/api/v1/search`, on by default) returns each stream's address, file name, size and, where known, its track list (language, codec, name). Login: config UUID + password.
- AIOStreams Jellyfin: same login; embedded tracks are listed once the file was probed. Its subtitle route serves add-on/stream files only; I found no extraction of embedded ones.
- RemuxDB: public lookup by IMDb id, no login; track lists, no text or timing.

## Routes
| Route | Needs from owner | Read from the video, subtitle only | Provider risk | Work |
|---|---|---|---|---|
| A. Search API, then add-on reads the file | AIOStreams login stored on the server; a full stream search per title (indexer calls unless cached) | Timing: Nuvio's cap is 24 MiB / 16 reads. Text: the Matroska index holds no text, so (inferred) about one read per line, ~1,500, or the whole file. On usenet each small read fetches a whole article: inferred up to ~1 GB | High: usenet traffic; a debrid account used from a second address (AIOStreams avoids that itself) | Large |
| B. Jellyfin instead of search | Same login | Same as A (track list only) | Same | Large |
| C. RemuxDB track list only | Nothing | None | None; third party learns the titles asked | Small, but only says "this file has Chinese", which the player's menu already shows |

PGS (picture) Chinese cannot be used as text without OCR, on any route. Its timing can be used.

## Timing only: Nuvio already does it
AutoSync is on by default, reads the embedded index (Matroska incl. PGS, or MP4) on the viewer's device, and retimes the chosen subtitle; it can also try other same-language entries. Left to gain: choosing the right English reference *before* merging, and players without AutoSync. Too little for routes A/B's cost.

## Ask upstream
**AIOStreams (recommended):** pass the release name for scrambled plain files too. Today `innerDisplayName` (`usenet/integration/naming.ts`) does it only for a single file inside an archive; `collectLibraryFiles` (`usenet/integration/library.ts`) keeps `f.name` for plain files. Change: when the release has one video and its name is obfuscated (`isProbablyObfuscated`), name it release name + extension, without changing how the file is opened. Not checked: that this covers every path that sets the stream's `filename`.

**Nuvio (only if the owner wants embedded Chinese with English):** show a second track at once (mpv `secondary-sid`) with a picker. That needs no change in this add-on. Not tested; Android's ExoPlayer player and picture subtitles may not manage it.

## Evidence
N = `NuvioDesktop/composeApp/src`, A = `aios/packages`.
- Extras: N `commonMain/.../player/AddonSubtitleLoader.kt:36-52`; add-on: `src/addon.js` `videoFile`.
- One track: N `desktopMain/native/windows/player_bridge.cpp:1278-1290, 1843`; no `secondary-sid` anywhere in NuvioDesktop or NuvioMobile.
- AutoSync: N `commonMain/.../autosync/AutoSyncPreferencesRepository.kt:15`, `EmbeddedSubtitleTimelineLoader.kt:19-30, 44-45, 55`, `AutomaticSubtitleSync.kt:403-437`.
- Search API: A `server/src/routes/api/search.ts:114, 170`, `core/src/transformers/api.ts:90, 120`, `core/src/config/schema/api.ts:134`.
- Jellyfin: A `core/src/jellyfin/media.ts:595, 733`, `server/src/routes/jellyfin/subtitles.ts`, `users.ts:402`.
- Second address: A `core/src/config/schema/media-info.ts:28-33`. RemuxDB: `core/src/remuxdb/client.ts:175`.
- Names: A `core/src/usenet/integration/naming.ts:41-54`, `library.ts:281-305`; NOTES.md v0.13.0.
