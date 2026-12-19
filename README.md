# AudioFlow

AudioFlow will let you paste a direct HTTPS link to a media file, choose an audio bitrate and download an MP3. Local uploads will follow.

## Project status

Planning and repository setup. There is no runnable app yet.

## First milestone

- Build a Node.js API in TypeScript that accepts direct media URLs.
- Validate destinations and redirects, enforce size limits and reject unsupported media.
- Convert the audio track with FFmpeg and clean up temporary files.
- Test the download flow with a generated media fixture.

Use media you own or have permission to download. Streaming platform pages are outside the first milestone.

## Development

Keep main stable. Create a short-lived branch for each change, write focused Conventional Commits and open a pull request with verification steps before merging.
