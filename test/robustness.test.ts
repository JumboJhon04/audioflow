import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { api } from "../src/server.ts";
import { mp3Filename, disposition } from "../src/filename.ts";

async function start(t: any, server: ReturnType<typeof api>) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}
const body = JSON.stringify({ url: "https://example.org/audio.mp4" });
const headers = { "Content-Type": "application/json" };
const waiting = (_url: URL, signal: AbortSignal) =>
  delay(10000, Buffer.from("x"), { signal });

test("filenames preserve accents and reject paths, control characters and Windows device names", () => {
  assert.equal(mp3Filename("Canción: prueba / uno?"), "Canción prueba uno.mp3");
  assert.equal(mp3Filename("CON"), "_CON.mp3");
  assert.equal(mp3Filename("..."), "audioflow.mp3");
  assert.equal(mp3Filename("voz.m4a"), "voz.mp3");
  const header = disposition(mp3Filename("título\r\nInjected: 1"));
  assert(!/[\r\n]/.test(header));
  assert(header.includes("filename*=UTF-8''t%C3%ADtulo"));
  assert(mp3Filename("a".repeat(300)).length <= 124);
});

test("concurrent requests are rejected and cancelling the active download frees the slot", async (t) => {
  let entered!: () => void;
  const ready = new Promise<void>((resolve) => (entered = resolve));
  let stopped!: () => void;
  const aborted = new Promise<void>((resolve) => (stopped = resolve));
  const url = await start(
    t,
    api(async (source, signal) => {
      entered();
      try {
        return await waiting(source, signal);
      } finally {
        stopped();
      }
    }),
  );
  const controller = new AbortController();
  const pending = fetch(url + "/convert", {
    method: "POST",
    headers,
    body,
    signal: controller.signal,
  });
  const rejected = assert.rejects(pending, { name: "AbortError" });
  await ready;
  assert.equal(
    (await fetch(url + "/convert", { method: "POST", headers, body })).status,
    429,
  );
  controller.abort();
  await rejected;
  await aborted;
  const retry = await fetch(url + "/convert", {
    method: "POST",
    headers,
    body: "{",
  });
  assert.equal(retry.status, 400);
});

test("download deadline returns 504 and allows another request", async (t) => {
  const url = await start(t, api(waiting, undefined, { timeoutMs: 50 }));
  assert.equal(
    (await fetch(url + "/convert", { method: "POST", headers, body })).status,
    504,
  );
  assert.equal(
    (await fetch(url + "/convert", { method: "POST", headers, body: "{" }))
      .status,
    400,
  );
});

test("a stalled upload times out instead of holding the conversion slot", async (t) => {
  const url = await start(t, api(undefined, undefined, { timeoutMs: 50 }));
  const result = await new Promise<number>((resolve, reject) => {
    const req = request(
      url + "/convert",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Length": "100",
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
    req.write(Buffer.from("x"));
  });
  assert.equal(result, 504);
  assert.equal(
    (await fetch(url + "/convert", { method: "POST", headers, body: "{" }))
      .status,
    400,
  );
});

test("oversized uploads without a content length are rejected and release the slot", async (t) => {
  const url = await start(t, api());
  const result = await new Promise<number>((resolve, reject) => {
    const req = request(
      url + "/convert",
      {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode!));
      },
    );
    req.on("error", reject);
    const chunk = Buffer.alloc(1024 * 1024);
    for (let n = 0; n < 33; n++) req.write(chunk);
    req.end();
  });
  assert.equal(result, 413);
  assert.equal(
    (await fetch(url + "/convert", { method: "POST", headers, body: "{" }))
      .status,
    400,
  );
});

test("SSE reports real stages and UTF-8 titles are returned in download headers", async (t) => {
  const url = await start(
    t,
    api(
      undefined,
      async (_url, _signal, report) => {
        report({ stage: "downloading", percent: 42 });
        return { data: Buffer.from("fixture"), title: "Canción / de prueba" };
      },
      { convert: async () => Buffer.from("mp3") },
    ),
  );
  const id = "test-progress-123";
  const events = await fetch(url + "/progress/" + id);
  const result = await fetch(url + "/convert", {
    method: "POST",
    headers: { ...headers, "X-Conversion-Id": id },
    body: JSON.stringify({ url: "https://youtu.be/aqz-KE-bpKQ" }),
  });
  assert.equal(result.status, 200);
  assert(
    result.headers
      .get("content-disposition")
      ?.includes("Canci%C3%B3n%20de%20prueba.mp3"),
  );
  const stream = await events.text();
  assert(stream.includes('"percent":42'));
  assert(stream.includes('"stage":"converting"'));
  assert(stream.includes('"stage":"done"'));
});

test("cancellation during conversion reaches the worker and releases the slot", async (t) => {
  let entered!: () => void, stopped!: () => void;
  const ready = new Promise<void>((resolve) => (entered = resolve));
  const aborted = new Promise<void>((resolve) => (stopped = resolve));
  const url = await start(
    t,
    api(async () => Buffer.from("fixture"), undefined, {
      convert: async (_data, _bitrate, signal) => {
        entered();
        try {
          return await delay(10000, Buffer.from("mp3"), { signal });
        } finally {
          stopped();
        }
      },
    }),
  );
  const controller = new AbortController();
  const pending = fetch(url + "/convert", {
    method: "POST",
    headers,
    body,
    signal: controller.signal,
  });
  const rejected = assert.rejects(pending, { name: "AbortError" });
  await ready;
  controller.abort();
  await rejected;
  await aborted;
  assert.equal(
    (await fetch(url + "/convert", { method: "POST", headers, body: "{" }))
      .status,
    400,
  );
});

test("disconnecting during upload does not crash the server or retain the slot", async (t) => {
  const server = api();
  const url = await start(t, server);
  const received = once(server, "request");
  const req = request(url + "/convert", {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": "1000",
    },
  });
  req.on("error", () => {});
  req.write("x");
  await received;
  req.destroy();
  let status = 429;
  for (let attempt = 0; attempt < 30 && status === 429; attempt++) {
    await delay(5);
    status = (
      await fetch(url + "/convert", { method: "POST", headers, body: "{" })
    ).status;
  }
  assert.equal(status, 400);
});
