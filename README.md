# AudioFlow

Convert local MP4/M4A files, direct HTTPS media links and public YouTube videos
into downloadable MP3s using Node.js, TypeScript and FFmpeg.

## Local setup

Install Node.js 24.2+ and FFmpeg with libmp3lame and ffprobe on PATH.

```sh
npm ci
npm run check
npm test
npm start
```

Visit http://127.0.0.1:3000 to paste a link or upload a local MP4 or M4A file. Choose
a bitrate, convert, preview and download the MP3. YouTube additionally requires
the official [yt-dlp executable](https://github.com/yt-dlp/yt-dlp#installation)
on PATH, or an absolute executable path in `YTDLP_PATH`. Node.js is used as its
JavaScript runtime; the official standalone build includes its required components.

### Windows (PowerShell)

Install Node.js 24.2+ and a Windows FFmpeg build with `ffmpeg.exe` and `ffprobe.exe`
from a provider linked on [FFmpeg's download page](https://ffmpeg.org/download.html).
Add its `bin` directory to PATH, then open a new PowerShell window.

```powershell
cd C:\Users\User\Videos\audioflow
node --version
ffmpeg -version
ffprobe -version
npm ci
npm run check
npm test
npm start
```

For the portable build used in this checkout, add it to the current terminal's PATH
before running the commands above:

```powershell
$ffmpegBin = (Get-ChildItem .\tmp\tools\ffmpeg -Filter ffmpeg.exe -Recurse | Select-Object -First 1).DirectoryName
$env:Path = "$ffmpegBin;$env:Path"
$env:YTDLP_PATH = Join-Path $PWD 'tmp\tools\yt-dlp\yt-dlp.exe'
```

Keep the terminal open while using http://127.0.0.1:3000. Stop the server with
`Ctrl+C`. After editing `index.html`, restart `npm start` and refresh the browser;
the page is read when the server starts.

To check a conversion, select **Archivo local**, choose an MP4 or M4A with audio
(up to 32 MiB), select **Equilibrado (192 kbps)** and click **Crear mi MP3**. Preview
the result and select **Guardar MP3**. You can also drag one file onto the upload
area. Quality choices explain their intended use and estimate decimal MB per
minute and per five minutes; a higher bitrate cannot restore detail absent from
the source.

During a conversion, AudioFlow shows the current upload, download or conversion
stage. Uploads and downloads show a percentage when the total is known; conversion
uses an indeterminate indicator. The percentage applies to the current stage,
not the whole operation. **Cancelar** aborts the request and stops server work;
the conversion slot is released after cancellation is processed.

YouTube downloads use the video's title as the MP3 filename. Unsupported filename
characters are removed, Unicode accents are preserved and missing titles fall back
to `audioflow.mp3`. Local uploads retain their original basename.

The **Enlace** option accepts direct HTTPS media URLs and individual YouTube
videos (`youtube.com/watch?v=…`, `youtu.be/…`, Shorts and embed links). YouTube
videos must be public, without age restrictions, and at most 20 minutes long.
The downloaded audio must also fit the 32 MiB input limit.
Live streams and playlist-only links are unsupported. Video links containing a
playlist parameter convert only the selected video. Instagram and other platforms
remain unsupported.

YouTube access depends on the platform: unavailable videos, download blocks,
missing M4A audio formats and extraction failures produce a clear error. AudioFlow
does not use browser cookies, accounts or authentication. If access fails, upload
a local copy you are allowed to convert. Update the official yt-dlp installation
when platform changes require it; AudioFlow does not auto-update executables.

To test with public licensed media, paste the official Blender upload of
[Big Buck Bunny](https://www.youtube.com/watch?v=aqz-KE-bpKQ), choose a quality and
select **Crear mi MP3**. This downloads only the audio track; video resolution
does not affect the MP3 bitrate you select.

## Trim after conversion

Once the MP3 is ready, select **Recortar audio** beside **Guardar MP3** to open
the trim editor. It stays collapsed until needed. **Cerrar recorte** hides the
editor while preserving the selection and any generated clip; open it again to
continue. Set start
and end times as `mm:ss` or `mm:ss.mmm`, move the sliders, or select **Usar posición
actual** while listening to the original. **Escuchar selección** previews that
range. Select **Crear recorte**, preview the second player and choose **Guardar
recorte**. Its filename ends in `-recorte.mp3`; the original download stays available.

Each cut uses the original converted MP3 kept in the browser, so making another
cut does not download the video again or trim an already trimmed copy. **Usar toda
la pista** resets the selection. Changing the selection discards only the previous
clip, and starting a new conversion clears the editor. **Cancelar recorte** aborts
the server request without discarding the original.

Trimming copies MP3 frames without re-encoding. Boundaries can differ by a few
hundredths of a second. Selections must be at least 0.1 seconds long and within
the original duration. Trim uploads are capped at 48 MiB and share the converter's
single worker and 60-second deadline. Temporary files are removed afterward.

`POST /trim` accepts the MP3 bytes as `application/octet-stream`, with start and
end seconds in `X-Trim-Start` and `X-Trim-End`. It returns `audio/mpeg` or a JSON
error. This endpoint has no URL input and cannot download remote media.

## Convert from the command line

Replace the example URL with a direct link to media you have permission to download.

```sh
curl --fail --output audioflow.mp3 http://127.0.0.1:3000/convert \
  -H 'Content-Type: application/json' \
  -d '{"url":"https://example.org/audio.mp4","bitrate":192}'
```

POST /convert returns audio/mpeg or a JSON error. Choose 128, 192 (default), 256 or 320 kbps. GET /health returns ok.

For live progress, open `GET /progress/<id>` as a Server-Sent Events connection,
then send the same ID in the `X-Conversion-Id` header of `POST /convert`. IDs accept
8–64 letters, numbers or hyphens. Events contain `stage` and an optional `percent`.
The UI creates a fresh UUID for each operation. Progress channels are capped at
eight, close on completion and expire after 75 seconds. Closing the conversion
request cancels its download or FFmpeg process; closing only the progress stream
does not cancel the conversion. Binary API clients can continue without progress.

Successful responses include a UTF-8 `filename*` in `Content-Disposition` for
the suggested YouTube download name.

## Scope

- Direct file links require public IPv4 over HTTPS on port 443 without redirects.
- YouTube URLs are normalized to a single video ID and passed only to yt-dlp's
  YouTube extractor. Its separate HTTPS media download is capped at 32 MiB and
  only accepts M4A audio; user configuration and plugins are disabled.
- One conversion at a time. Input and output are buffered in memory with limits of 32 MiB and 48 MiB respectively. Download and conversion share a 60-second abort signal.
- Local development only. Isolate FFmpeg and add authentication and resource quotas before exposing the API publicly.
- Tests substitute direct and YouTube downloads with generated media and inspect
  real HTTP responses using ffprobe. Unit tests cover URL validation, downloader
  options and failure mapping. CI does not contact YouTube or require yt-dlp.

## Development

Use Git Flow: keep `main` stable, integrate work into `develop` and create an
independent `feature/<name>` branch from `develop` for each feature. Feature pull
requests target `develop`; releases target `main`. The converter currently lives
in `develop`, including the interface and YouTube support. Start new feature
branches from the latest `develop` and open feature pull requests against it.

Write Conventional Commits in English (for example, `feat: use an orange converter
theme`) without adding Codex as a coauthor. Include verification steps in pull
requests and obtain explicit authorization before merging.
