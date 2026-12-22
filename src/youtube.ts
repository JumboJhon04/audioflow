import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Reporter } from "./progress.ts";
import type { Readable } from "node:stream";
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
) => Promise<{ stdout: Buffer }> & { child?: { stderr: Readable | null } };

export async function downloadYouTube(
  url: URL,
  signal: AbortSignal,
  run: Runner = promisify(execFile),
  report: Reporter = () => {},
) {
  const canonical = parseYouTubeLink(url);
  if (!canonical)
    throw new Failure(400, "Expected a YouTube URL", "YOUTUBE_URL_INVALID");
  const dir = await mkdtemp(join(tmpdir(), "audioflow-title-"));
  const titlePath = join(dir, "title.json");
  try {
    const pending = run(
      process.env.YTDLP_PATH || "yt-dlp",
      [
        "--ignore-config",
        "--no-plugin-dirs",
        "--no-cache-dir",
        "--no-playlist",
        "--progress",
        "--newline",
        "--progress-delta",
        "0.2",
        "--progress-template",
        "download:AF_PROGRESS:%(progress._percent_str)s",
        "--print-to-file",
        "before_dl:%(title)j",
        titlePath,
        "--no-simulate",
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
    let partial = "",
      lastPercent = -1;
    pending.child?.stderr?.on("data", (chunk: Buffer) => {
      partial += chunk.toString();
      const lines = partial.split(/[\r\n]+/);
      partial = lines.pop() ?? "";
      if (partial.length > 8192) partial = "";
      for (const line of lines) {
        const match = line.match(/^AF_PROGRESS:\s*(\d+(?:\.\d+)?)%/);
        if (!match) continue;
        const percent = Math.min(100, Math.floor(Number(match[1])));
        if (percent !== lastPercent) {
          report({ stage: "downloading", percent });
          lastPercent = percent;
        }
      }
    });
    const { stdout } = await pending;
    if (!stdout.length)
      throw new Failure(
        422,
        "YouTube video is unavailable or exceeds limits",
        "YOUTUBE_UNAVAILABLE",
      );
    let title: string | undefined;
    try {
      const value: unknown = JSON.parse(
        (await readFile(titlePath, "utf8")).trim(),
      );
      if (typeof value === "string") title = value;
    } catch {
      /* A missing title must not discard valid audio. */
    }
    return { data: stdout, title };
  } catch (error) {
    if (signal.aborted) throw signal.reason;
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
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
