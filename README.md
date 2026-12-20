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

Create a short-lived branch from main, use Conventional Commits and open a pull request with verification steps.
