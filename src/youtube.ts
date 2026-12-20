import {
  execFile,
  type ExecFileOptionsWithBufferEncoding,
} from "node:child_process";
import { promisify } from "node:util";
import { Failure } from "./download.ts";

const hosts = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
]);

// Only canonical single-video URLs reach the external downloader.
export function parseYouTubeLink(url: URL): URL | undefined {
  if (!hosts.has(url.hostname)) return;
  const path = url.pathname.split("/").filter(Boolean);
  const id =
    url.hostname === "youtu.be" && path.length === 1
      ? path[0]
      : url.pathname === "/watch"
        ? url.searchParams.get("v")
        : path.length === 2 && ["shorts", "embed", "live"].includes(path[0])
          ? path[1]
          : null;
  if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id))
    throw new Failure(
      400,
      "Expected a single YouTube video URL",
      "YOUTUBE_URL_INVALID",
    );
  return new URL("https://www.youtube.com/watch?v=" + id);
}

type Runner = (
  command: string,
  args: string[],
  options: ExecFileOptionsWithBufferEncoding,
) => Promise<{ stdout: Buffer }>;

export async function downloadYouTube(
  url: URL,
  signal: AbortSignal,
  run: Runner = promisify(execFile),
) {
  const canonical = parseYouTubeLink(url);
  if (!canonical)
    throw new Failure(400, "Expected a YouTube URL", "YOUTUBE_URL_INVALID");
  try {
    const { stdout } = await run(
      process.env.YTDLP_PATH || "yt-dlp",
      [
        "--ignore-config",
        "--no-plugin-dirs",
        "--no-cache-dir",
        "--no-playlist",
        "--no-progress",
        "--no-warnings",
        "--no-colors",
        "--no-remote-components",
        "--no-js-runtimes",
        "--js-runtimes",
        "node:" + process.execPath,
        "--use-extractors",
        "youtube",
        "--socket-timeout",
        "15",
        "--retries",
        "1",
        "--extractor-retries",
        "1",
        "--max-filesize",
        "33554432",
        "--match-filters",
        "!is_live & duration <= 1200 & age_limit = 0",
        "--format",
        "bestaudio[ext=m4a][protocol=https]",
        "--output",
        "-",
        "--",
        canonical.href,
      ],
      {
        encoding: "buffer",
        signal,
        killSignal: "SIGKILL",
        maxBuffer: 32 * 1024 * 1024,
        windowsHide: true,
      },
    );
    if (!stdout.length)
      throw new Failure(
        422,
        "YouTube video is unavailable or exceeds limits",
        "YOUTUBE_UNAVAILABLE",
      );
    return stdout;
  } catch (error) {
    if (error instanceof Failure) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT")
      throw new Failure(503, "yt-dlp unavailable", "YTDLP_UNAVAILABLE");
    if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
      throw new Failure(413, "Maximum input is 32 MiB", "INPUT_TOO_LARGE");
    throw new Failure(
      422,
      "Cannot download this YouTube video",
      "YOUTUBE_UNAVAILABLE",
    );
  }
}
