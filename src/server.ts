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

export function api(load = download, loadYouTube = downloadYouTube) {
  let busy = false;
  return createServer(async (req, res) => {
    const fail = (status: number, error: string, code?: string) =>
      res
        .writeHead(status, { "Content-Type": "application/json" })
        .end(JSON.stringify({ error, code }));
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
    if (req.method !== "POST" || req.url !== "/convert") {
      fail(404, "Unknown route");
      return;
    }
    const upload = req.headers["content-type"] === "application/octet-stream";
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
    const cancel = new AbortController();
    res.on("close", () => cancel.abort());
    const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(60000)]);
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const part of req.iterator({ destroyOnReturn: false })) {
        size += part.length;
        if (size > (upload ? 32 * 1024 * 1024 : 8192))
          throw new Failure(413, "Request too large");
        chunks.push(part);
      }
      const body = Buffer.concat(chunks);
      const { url, bitrate = 192 } = upload
        ? { bitrate: Number(req.headers["x-bitrate"] ?? 192), url: null }
        : (JSON.parse(body.toString()) ?? {});
      if (![128, 192, 256, 320].includes(bitrate))
        throw new Failure(400, "Invalid bitrate");
      if (busy) throw new Failure(429, "Try again later");
      busy = true;
      acquired = true;
      const source = upload ? null : parseLink(url);
      const youtube = source && parseYouTubeLink(source);
      const mp3 = await convert(
        upload
          ? body
          : youtube
            ? await loadYouTube(youtube, signal)
            : await load(source!, signal),
        bitrate,
        signal,
      );
      res
        .writeHead(200, {
          "Content-Type": "audio/mpeg",
          "Content-Disposition": 'attachment; filename="audioflow.mp3"',
        })
        .end(mp3);
    } catch (e) {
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
