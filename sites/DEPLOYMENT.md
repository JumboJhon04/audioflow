# AudioFlow on ChatGPT Sites

Sites hosts the interface and a streaming HTTP proxy. The converter runs separately
in Docker because Sites' Cloudflare Workers cannot run FFmpeg or yt-dlp executables.
The Site starts owner-private and keeps the backend token server-side.

## Backend

1. Build the repository's Dockerfile on a container hosting service.
2. Set `HOST=0.0.0.0` and the provider's `PORT`. Set `AUDIOFLOW_API_TOKEN` to a random
   secret containing at least 32 characters. Never put it in Git or chat.
3. The service must provide a public HTTPS origin such as `https://your-service.example`.
4. Its health check is `/health`. All other endpoints require
   `Authorization: Bearer <AUDIOFLOW_API_TOKEN>`.

For local Docker testing, start Docker Desktop and run:

```sh
docker build -t audioflow-api .
docker run --rm --env-file .env -p 127.0.0.1:3000:3000 audioflow-api
```

Create the untracked `.env` file using `.env.example` and supply a random token.
The container runs as the unprivileged `node` user and installs FFmpeg and the
pinned yt-dlp Python package from their package sources. Update the yt-dlp build
argument when platform changes require an update. Executables are not committed.

## Render starting configuration

`render.yaml` describes a Free Docker web service on `feature/sites-deployment`
with auto-deploy disabled and a generated secret token. The free plan is suitable
for evaluating the app, with idle spin-down and resource/usage limits; consult
[Render's current free-service documentation](https://render.com/docs/free).
Do not upgrade or add paid resources without the owner's approval. Change the
source branch to `develop` after the feature PR is merged with approval.

YouTube may reject downloads from datacenter IP addresses. Verify a real public
video from the deployed service before claiming YouTube works online. Do not add
cookies, proxies or account credentials to get around platform restrictions.

## Sites configuration and publication

The registered project ID is tracked in `.openai/hosting.json`. The interface is
embedded into the Worker during `npm run build:site`, producing `dist/server/index.js`.
The source Worker is `sites/worker.ts`; edit it rather than the generated artifact.

Set these values in the Site's environment settings:

- `AUDIOFLOW_API_URL`: the backend's HTTPS origin, with no path, query or credentials.
- `AUDIOFLOW_API_TOKEN`: enable **Secret** and use the same token as the backend.
  Enter it directly in the settings, never in chat or browser JavaScript.

Deploy only after both values are configured and the backend is running. Preserve
owner-private access. The Worker proxies only `/convert`, `/progress/<id>` and
`/health`, requires the identity supplied by Sites, and keeps visitor cookies and
credentials out of backend requests. MP3 and SSE responses stream through it.
The backend token does not appear in the HTML or downloadable client code.

The proxy also accepts `POST /trim` and forwards `X-Trim-Start` and `X-Trim-End`
for post-conversion audio editing. Before deploying the editor, integrate the
audio-trimming feature into `develop` with approval and update this deployment
branch from that base. The proxy alone does not add the editor or FFmpeg trim
endpoint to an older backend. Trim requests upload the existing MP3 (up to 48 MiB)
and never re-download the video.

After configuration, build and package using the Sites source workflow, then save
and deploy that exact source version. Apply future changes through the AudioFlow
Git Flow feature/develop process before synchronizing the Site source.

## Verification

Run `npm run check`, `npm test` and `npm run build:site`. Test protected backend
requests, streamed progress, cancellation, upload and UTF-8 download names. A
successful local proxy test does not verify the hosted Cloudflare connection or
the provider's YouTube access. Test the complete deployed flow before publishing.
