import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { download, Failure, parseLink } from "./download.ts";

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

export function api(load = download) {
  let busy = false;
  return createServer(async (req, res) => {
    const fail = (status: number, error: string) =>
      res
        .writeHead(status, { "Content-Type": "application/json" })
        .end(JSON.stringify({ error }));
    if (req.method === "GET" && req.url === "/health") {
      res.end("ok");
      return;
    }
    if (req.method !== "POST" || req.url !== "/convert") {
      fail(404, "Unknown route");
      return;
    }
    if (req.headers["content-type"]?.split(";")[0] !== "application/json") {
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
      let body = "";
      req.setEncoding("utf8");
      for await (const part of req.iterator({ destroyOnReturn: false })) {
        body += part;
        if (body.length > 8192) throw new Failure(413, "Request too large");
      }
      const { url, bitrate = 192 } = JSON.parse(body) ?? {};
      const link = parseLink(url);
      if (![128, 192, 256, 320].includes(bitrate))
        throw new Failure(400, "Invalid bitrate");
      if (busy) throw new Failure(429, "Try again later");
      busy = true;
      acquired = true;
      const mp3 = await convert(await load(link, signal), bitrate, signal);
      res
        .writeHead(200, {
          "Content-Type": "audio/mpeg",
          "Content-Disposition": 'attachment; filename="audioflow.mp3"',
        })
        .end(mp3);
    } catch (e) {
      if (signal.aborted) fail(504, "Conversion timed out");
      else if (e instanceof Failure) fail(e.status, e.message);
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
