import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { request } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { api } from "../src/server.ts";
import { validateTrimRange, trimAudio } from "../src/trim.ts";
import { Failure } from "../src/download.ts";

function fixture() {
  return execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:duration=2",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=880:duration=2",
    "-filter_complex",
    "[0:a][1:a]concat=n=2:v=0:a=1",
    "-c:a",
    "libmp3lame",
    "-b:a",
    "192k",
    "-f",
    "mp3",
    "pipe:1",
  ]);
}
function probe(data: Buffer) {
  return JSON.parse(
    execFileSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration:stream=codec_name,bit_rate",
        "-of",
        "json",
        "pipe:0",
      ],
      { input: data },
    ).toString(),
  );
}

test("trims the converted MP3 without changing its bitrate or modifying the original", async () => {
  const original = fixture(),
    snapshot = Buffer.from(original);
  const clip = await trimAudio(original, 2.2, 3.2, AbortSignal.timeout(10000));
  assert.deepEqual(original, snapshot);
  const info = probe(clip);
  assert.equal(info.streams[0].codec_name, "mp3");
  assert.equal(info.streams[0].bit_rate, "192000");
  // A seekable file is needed for an exact duration estimate from an MP3 stream.
  const frames = execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-i",
      "pipe:0",
      "-f",
      "s16le",
      "-ac",
      "1",
      "-ar",
      "44100",
      "pipe:1",
    ],
    { input: clip },
  );
  const seconds = frames.length / (44100 * 2);
  assert(
    Math.abs(seconds - 1) < 0.09,
    `Expected about 1 second, got ${seconds}`,
  );
  let crossings = 0;
  for (let offset = 2; offset < frames.length; offset += 2)
    if (frames.readInt16LE(offset - 2) <= 0 && frames.readInt16LE(offset) > 0)
      crossings++;
  const frequency = crossings / seconds;
  assert(
    frequency > 820 && frequency < 940,
    `Expected the 880 Hz section, got ${frequency}`,
  );
  assert(clip.length < original.length);
});

test("rejects invalid, empty, reversed and out-of-bounds trim ranges", async () => {
  assert.doesNotThrow(() => validateTrimRange(0.2, 0.3));
  for (const [start, end] of [
    [-1, 2],
    [2, 1],
    [0, 0],
    [0, 0.01],
    [NaN, 2],
    [0, Infinity],
  ])
    assert.throws(
      () => validateTrimRange(start, end),
      (error) => error instanceof Failure && error.status === 400,
    );
  const input = fixture();
  await assert.rejects(
    trimAudio(input, 1, 20, AbortSignal.timeout(10000)),
    (error) => error instanceof Failure && error.code === "INVALID_TRIM_RANGE",
  );
  await assert.rejects(
    trimAudio(Buffer.from("not audio"), 0, 1, AbortSignal.timeout(10000)),
    (error) => error instanceof Failure && error.code === "INVALID_TRIM_AUDIO",
  );
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(trimAudio(input, 0, 1, controller.signal), {
    name: "AbortError",
  });
});

test("HTTP trim returns MP3 and releases the worker after invalid media or ranges", async (t) => {
  const server = api().listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;
  const post = (data: Buffer, start: string, end: string) =>
    fetch(base + "/trim", {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Trim-Start": start,
        "X-Trim-End": end,
      },
      body: new Uint8Array(data),
    });
  assert.equal((await post(Buffer.from("invalid"), "0", "1")).status, 422);
  assert.equal((await post(Buffer.alloc(0), "NaN", "1")).status, 400);
  assert.equal(
    (
      await fetch(base + "/trim", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      })
    ).status,
    415,
  );
  const result = await post(fixture(), "1", "2.5");
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("content-type"), "audio/mpeg");
  assert.match(result.headers.get("content-disposition")!, /recorte/);
  assert.equal(
    probe(Buffer.from(await result.arrayBuffer())).streams[0].codec_name,
    "mp3",
  );
  const oversized = await new Promise<number>((resolve, reject) => {
    const req = request(
      base + "/trim",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(48 * 1024 * 1024 + 1),
          "X-Trim-Start": "0",
          "X-Trim-End": "1",
        },
      },
      (res) => {
        res.resume();
        res.on("end", () => {
          resolve(res.statusCode!);
          req.destroy();
        });
      },
    );
    req.on("error", reject);
    req.flushHeaders();
  });
  assert.equal(oversized, 413);
});

test("trim cancellation and timeout release the shared conversion worker", async (t) => {
  let entered!: () => void, stopped!: () => void;
  let ready = new Promise<void>((resolve) => (entered = resolve));
  let done = new Promise<void>((resolve) => (stopped = resolve));
  const server = api(undefined, undefined, {
    timeoutMs: 150,
    trim: async (_data, _start, _end, signal) => {
      entered();
      try {
        return await delay(10000, Buffer.from("clip"), { signal });
      } finally {
        stopped();
      }
    },
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;
  const options = {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "X-Trim-Start": "0",
      "X-Trim-End": "1",
    },
    body: "fixture",
  };
  const controller = new AbortController();
  const pending = fetch(base + "/trim", {
    ...options,
    signal: controller.signal,
  });
  const rejected = assert.rejects(pending, { name: "AbortError" });
  await ready;
  assert.equal(
    (
      await fetch(base + "/convert", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      })
    ).status,
    429,
  );
  controller.abort();
  await rejected;
  await done;
  ready = new Promise<void>((resolve) => (entered = resolve));
  done = new Promise<void>((resolve) => (stopped = resolve));
  const timeout = fetch(base + "/trim", options);
  await ready;
  assert.equal((await timeout).status, 504);
  await done;
  assert.equal(
    (
      await fetch(base + "/convert", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{",
      })
    ).status,
    400,
  );
});
