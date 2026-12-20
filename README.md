# AudioFlow

Convert a direct HTTPS link to an MP4 or M4A file into a downloadable MP3 using Node.js, TypeScript and FFmpeg.

## Local setup

Install Node.js 24.2+ and FFmpeg with libmp3lame and ffprobe on PATH.

```sh
npm ci
npm run check
npm test
npm start
```

Visit http://127.0.0.1:3000 to paste a direct link or upload a local MP4 or M4A file. Choose a bitrate, convert, preview and download the MP3.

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

The **Enlace directo** option needs an HTTPS URL that serves the media file
directly. YouTube, Instagram and other streaming pages are not supported.

## Convert from the command line

Replace the example URL with a direct link to media you have permission to download.

```sh
curl --fail --output audioflow.mp3 http://127.0.0.1:3000/convert \
  -H 'Content-Type: application/json' \
  -d '{"url":"https://example.org/audio.mp4","bitrate":192}'
```

POST /convert returns audio/mpeg or a JSON error. Choose 128, 192 (default), 256 or 320 kbps. GET /health returns ok.

## Scope

- Public IPv4 over HTTPS on port 443. Redirects, streaming pages and playlists are unsupported.
- One conversion at a time. Input and output are buffered in memory with limits of 32 MiB and 48 MiB respectively. Download and conversion share a 60-second abort signal.
- Local development only. Isolate FFmpeg and add authentication and resource quotas before exposing the API publicly.
- Tests substitute the remote download with a generated MP4 and inspect the real HTTP response using ffprobe.

## Development

Use Git Flow: keep `main` stable, integrate work into `develop` and create an
independent `feature/<name>` branch from `develop` for each feature. Feature pull
requests target `develop`; releases target `main`. The converter currently lives
on `feature/converter-ui` while its pull request is open.

Write Conventional Commits in English (for example, `feat: use an orange converter
theme`) without adding Codex as a coauthor. Include verification steps in pull
requests and obtain explicit authorization before merging.
