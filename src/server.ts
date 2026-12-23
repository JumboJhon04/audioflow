import { trimAudio, validateTrimRange } from "./trim.ts";
import { readFileSync } from "node:fs";
const page = readFileSync(new URL("../index.html", import.meta.url));
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { download, Failure, parseLink } from "./download.ts";
import { downloadYouTube, parseYouTubeLink } from "./youtube.ts";
import { ProgressHub, type Reporter } from "./progress.ts";
import { mp3Filename, disposition } from "./filename.ts";

async function convert(data: Buffer, bitrate: number, signal: AbortSignal) {
  if (data.toString("ascii", 4, 8) !== "ftyp")
    throw new Failure(422, "Expected MP4 media");
  const dir = await mkdtemp(join(tmpdir(), "audioflow-"));
  try {
    const file = join(dir, "input.mp4");
    await writeFile(file, data);
    try {
      const { stdout } = await promisify(execFile)(
        "ffmpeg",
        [
          "-nostdin",
          "-v",
          "error",
          "-protocol_whitelist",
          "file",
          "-f",
          "mov",
          "-i",
          file,
          "-map",
          "0:a:0",
          "-map_metadata",
          "-1",
          "-ar",
          "44100",
          "-ac",
          "2",
          "-c:a",
          "libmp3lame",
          "-b:a",
          bitrate + "k",
          "-f",
          "mp3",
          "pipe:1",
        ],
        {
          encoding: "buffer",
          signal,
          killSignal: "SIGKILL",
          maxBuffer: 48 * 1024 * 1024,
        },
      );
      if (!stdout.length) throw new Error();
      return stdout;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        throw new Failure(500, "FFmpeg unavailable");
      throw new Failure(422, "Cannot convert audio within limits");
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function api(
  load = download,
  loadYouTube: (
    url: URL,
    signal: AbortSignal,
    report: Reporter,
  ) => Promise<Buffer | { data: Buffer; title?: string }> = (
    url,
    signal,
    report,
  ) => downloadYouTube(url, signal, undefined, report),
  options: {
    timeoutMs?: number;
    convert?: typeof convert;
    trim?: typeof trimAudio;
  } = {},
) {
  const progress = new ProgressHub();
  let busy = false;
  return createServer(async (req, res) => {
    const fail = (status: number, error: string, code?: string) => {
      if (!req.complete) {
        const drain = setTimeout(() => {
          if (!req.complete) req.destroy();
        }, 1000);
        drain.unref();
        req.once("end", () => clearTimeout(drain));
        req.resume();
      }
      res
        .writeHead(status, { "Content-Type": "application/json" })
        .end(JSON.stringify({ error, code }));
    };
    if (req.method === "GET" && req.url === "/") {
      res
        .writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "X-Frame-Options": "DENY",
        })
        .end(page);
      return;
    }
    if (req.method === "GET" && req.url === "/health") {
      res.end("ok");
      return;
    }
    const progressRoute = req.url?.match(/^\/progress\/([a-zA-Z0-9-]{8,64})$/);
    if (req.method === "GET" && progressRoute) {
      progress.connect(progressRoute[1], res);
      return;
    }
    const trimming = req.url === "/trim";
    if (req.method !== "POST" || (!trimming && req.url !== "/convert")) {
      fail(404, "Unknown route");
      return;
    }
    const upload = req.headers["content-type"] === "application/octet-stream";
    if (trimming && !upload) {
      fail(415, "Expected MP3 bytes");
      return;
    }
    if (
      !upload &&
      req.headers["content-type"]?.split(";")[0] !== "application/json"
    ) {
      fail(415, "Expected JSON");
      return;
    }
    if (busy) {
      fail(429, "Try again later");
      return;
    }
    let acquired = false;
    const idHeader = req.headers["x-conversion-id"];
    const id =
      typeof idHeader === "string" && /^[a-zA-Z0-9-]{8,64}$/.test(idHeader)
        ? idHeader
        : undefined;
    const report: Reporter = (event) => progress.report(id, event);
    const cancel = new AbortController();
    res.on("close", () => cancel.abort());
    const signal = AbortSignal.any([
      cancel.signal,
      AbortSignal.timeout(options.timeoutMs ?? 60000),
    ]);
    try {
      busy = true;
      acquired = true;
      const limit = trimming
        ? 48 * 1024 * 1024
        : upload
          ? 32 * 1024 * 1024
          : 8192;
      const body = await new Promise<Buffer>((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0,
          lastPercent = -1;
        const total = Number(req.headers["content-length"]);
        const cleanup = () => {
          req.off("data", data);
          req.off("end", end);
          req.off("error", error);
          signal.removeEventListener("abort", abort);
        };
        const error = (err: Error) => {
          cleanup();
          req.pause();

          reject(err);
        };
        const abort = () => error(signal.reason);
        const end = () => {
          cleanup();
          resolve(Buffer.concat(chunks));
        };
        const data = (part: Buffer) => {
          size += part.length;
          if (size > limit) {
            error(new Failure(413, "Request too large"));
            return;
          }
          chunks.push(part);
          const percent =
            total > 0
              ? Math.min(100, Math.floor((size / total) * 100))
              : undefined;
          if (upload && percent !== lastPercent) {
            report({ stage: "uploading", percent });
            lastPercent = percent ?? -1;
          }
        };
        if (total > limit) {
          error(new Failure(413, "Request too large"));
          return;
        }
        req.on("data", data);
        req.on("end", end);
        req.on("error", error);
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
      });
      if (trimming) {
        const start = Number(req.headers["x-trim-start"] ?? NaN);
        const end = Number(req.headers["x-trim-end"] ?? NaN);
        validateTrimRange(start, end);
        report({ stage: "converting" });
        const clip = await (options.trim ?? trimAudio)(
          body,
          start,
          end,
          signal,
        );
        signal.throwIfAborted();
        report({ stage: "done", percent: 100 });
        res
          .writeHead(200, {
            "Content-Type": "audio/mpeg",
            "Content-Disposition": disposition("audioflow-recorte.mp3"),
          })
          .end(clip);
        return;
      }
      const { url, bitrate = 192 } = upload
        ? { bitrate: Number(req.headers["x-bitrate"] ?? 192), url: null }
        : (JSON.parse(body.toString()) ?? {});
      if (![128, 192, 256, 320].includes(bitrate))
        throw new Failure(400, "Invalid bitrate");
      const source = upload ? null : parseLink(url);
      const youtube = source && parseYouTubeLink(source);
      report({ stage: upload ? "uploading" : "downloading" });
      const downloaded = upload
        ? body
        : youtube
          ? await loadYouTube(youtube, signal, report)
          : await load(source!, signal, report);
      signal.throwIfAborted();
      const media = Buffer.isBuffer(downloaded) ? downloaded : downloaded.data;
      if (media.length > 32 * 1024 * 1024)
        throw new Failure(413, "Maximum input is 32 MiB");
      const filename = mp3Filename(
        Buffer.isBuffer(downloaded) ? "audioflow" : downloaded.title,
      );
      report({ stage: "converting" });
      const mp3 = await (options.convert ?? convert)(media, bitrate, signal);
      signal.throwIfAborted();
      report({ stage: "done", percent: 100 });
      res
        .writeHead(200, {
          "Content-Type": "audio/mpeg",
          "Content-Disposition": disposition(filename),
        })
        .end(mp3);
    } catch (e) {
      report({ stage: "error" });
      if (res.destroyed) return;
      if (signal.aborted) fail(504, "Conversion timed out");
      else if (e instanceof Failure) fail(e.status, e.message, e.code);
      else if (e instanceof SyntaxError) fail(400, "Invalid JSON");
      else fail(502, "Media processing failed");
    } finally {
      if (acquired) busy = false;
    }
  });
}
if (import.meta.main)
  api().listen(3000, "127.0.0.1", () =>
    console.log("AudioFlow http://127.0.0.1:3000"),
  );
