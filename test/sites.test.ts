import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { execFileSync } from "node:child_process";
import { handleRequest } from "../sites/worker.ts";
import { api } from "../src/server.ts";

const env = {
  AUDIOFLOW_API_URL: "https://backend.example.org",
  AUDIOFLOW_API_TOKEN: "test-server-only-token",
};
const identity = { "oai-authenticated-user-id": "test-owner" };

test("Sites serves its page and requires identity and configuration before proxying", async () => {
  const page = await handleRequest(
    new Request("https://site.example.org/"),
    {},
    "<h1>AudioFlow</h1>",
  );
  assert.equal(page.status, 200);
  assert.equal(await page.text(), "<h1>AudioFlow</h1>");
  assert.equal(
    (
      await handleRequest(
        new Request("https://site.example.org/health"),
        env,
        "",
      )
    ).status,
    401,
  );
  const missing = await handleRequest(
    new Request("https://site.example.org/health", { headers: identity }),
    {},
    "",
  );
  assert.equal(missing.status, 503);
  assert.equal((await missing.json()).code, "SERVICE_NOT_CONFIGURED");
  for (const endpoint of [
    "http://backend.example.org",
    "https://user:password@backend.example.org",
    "https://backend.example.org/path",
    "https://backend.example.org/?key=x",
  ]) {
    assert.equal(
      (
        await handleRequest(
          new Request("https://site.example.org/health", { headers: identity }),
          { ...env, AUDIOFLOW_API_URL: endpoint },
          "",
        )
      ).status,
      503,
    );
  }
});

test("Sites proxies upload bytes and safe response headers without forwarding visitor cookies or credentials", async () => {
  const request = new Request("https://site.example.org/convert?ignored=true", {
    method: "POST",
    headers: {
      ...identity,
      "Content-Type": "application/octet-stream",
      "X-Bitrate": "320",
      "X-Conversion-Id": "test-channel-1",
      Authorization: "Bearer visitor-secret",
      Cookie: "session=private",
    },
    body: new Uint8Array([0, 1, 2, 255]),
  });
  const response = await handleRequest(request, env, "", async (upstream) => {
    assert.equal(upstream.url, "https://backend.example.org/convert");
    assert.equal(
      upstream.headers.get("authorization"),
      "Bearer " + env.AUDIOFLOW_API_TOKEN,
    );
    assert.equal(upstream.headers.get("cookie"), null);
    assert.equal(upstream.headers.get("oai-authenticated-user-id"), null);
    assert.equal(upstream.headers.get("x-bitrate"), "320");
    assert.deepEqual(
      new Uint8Array(await upstream.arrayBuffer()),
      new Uint8Array([0, 1, 2, 255]),
    );
    return new Response(new Uint8Array([1, 2]), {
      headers: {
        "Content-Type": "audio/mpeg",
        "Content-Disposition": "attachment; filename=audio.mp3",
        "Set-Cookie": "do-not-forward",
        Authorization: "server-secret",
      },
    });
  });
  assert.equal(
    response.headers.get("content-disposition"),
    "attachment; filename=audio.mp3",
  );
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal(response.headers.get("authorization"), null);
  assert.deepEqual(
    new Uint8Array(await response.arrayBuffer()),
    new Uint8Array([1, 2]),
  );
});

test("Sites streams progress immediately and propagates response cancellation and request abort", async () => {
  let cancelled = false;
  let upstreamRequest: Request | undefined;
  const controller = new AbortController();
  const source = new ReadableStream({
    start(stream) {
      stream.enqueue(
        new TextEncoder().encode('data: {"stage":"downloading"}\n\n'),
      );
    },
    cancel() {
      cancelled = true;
    },
  });
  const response = await handleRequest(
    new Request("https://site.example.org/progress/test-channel-1", {
      headers: identity,
      signal: controller.signal,
    }),
    env,
    "",
    async (request) => {
      upstreamRequest = request;
      return new Response(source, {
        headers: { "Content-Type": "text/event-stream" },
      });
    },
  );
  assert.equal(response.headers.get("content-type"), "text/event-stream");
  const reader = response.body!.getReader();
  assert.match(
    new TextDecoder().decode((await reader.read()).value),
    /downloading/,
  );
  await reader.cancel();
  assert(cancelled);
  controller.abort();
  assert(upstreamRequest?.signal.aborted);
});

test("Sites never follows backend redirects and preserves structured conversion errors", async () => {
  const request = new Request("https://site.example.org/health", {
    headers: identity,
  });
  assert.equal(
    (
      await handleRequest(request, env, "", async (upstream) => {
        assert.equal(upstream.redirect, "manual");
        return new Response(null, {
          status: 302,
          headers: { Location: "https://other.example.org/" },
        });
      })
    ).status,
    502,
  );
  assert.equal(
    (
      await handleRequest(request, env, "", async () => {
        throw new Error("private endpoint details");
      })
    ).status,
    502,
  );
  const error = await handleRequest(request, env, "", async () =>
    Response.json({ code: "YOUTUBE_UNAVAILABLE" }, { status: 422 }),
  );
  assert.equal(error.status, 422);
  assert.equal((await error.json()).code, "YOUTUBE_UNAVAILABLE");
  assert.equal(
    (
      await handleRequest(
        new Request("https://site.example.org/admin", { headers: identity }),
        env,
        "",
      )
    ).status,
    404,
  );
});

test("backend protects conversion and progress routes while leaving health checks available", async (t) => {
  const server = api(undefined, undefined, {
    apiToken: env.AUDIOFLOW_API_TOKEN,
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;
  assert.equal((await fetch(base + "/health")).status, 200);
  assert.equal((await fetch(base + "/")).status, 401);
  assert.equal((await fetch(base + "/progress/test-channel-1")).status, 401);
  assert.equal(
    (
      await fetch(base + "/convert", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await fetch(base + "/", {
        headers: { Authorization: "Bearer " + env.AUDIOFLOW_API_TOKEN },
      })
    ).status,
    200,
  );
  assert.equal(
    (await fetch(base + "/", { headers: { Authorization: "Bearer wrong" } }))
      .status,
    401,
  );
});

test("backend refuses non-local binding without a sufficiently strong configured token", () => {
  const childEnv = { ...process.env, HOST: "0.0.0.0", AUDIOFLOW_API_TOKEN: "" };
  assert.throws(
    () =>
      execFileSync(process.execPath, ["src/server.ts"], {
        env: childEnv,
        stdio: "pipe",
      }),
    (error: unknown) =>
      error instanceof Error &&
      error.message.includes("at least 32 characters"),
  );
});

test("Sites forwards trim bounds and MP3 bytes through the protected backend connection", async () => {
  const request = new Request("https://site.example.org/trim", {
    method: "POST",
    headers: {
      ...identity,
      "Content-Type": "application/octet-stream",
      "X-Trim-Start": "12.5",
      "X-Trim-End": "40",
    },
    body: new Uint8Array([73, 68, 51]),
  });
  const response = await handleRequest(request, env, "", async (upstream) => {
    assert.equal(upstream.url, "https://backend.example.org/trim");
    assert.equal(
      upstream.headers.get("authorization"),
      "Bearer " + env.AUDIOFLOW_API_TOKEN,
    );
    assert.equal(upstream.headers.get("x-trim-start"), "12.5");
    assert.equal(upstream.headers.get("x-trim-end"), "40");
    assert.deepEqual(
      new Uint8Array(await upstream.arrayBuffer()),
      new Uint8Array([73, 68, 51]),
    );
    return new Response("clip", { headers: { "Content-Type": "audio/mpeg" } });
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "clip");
  assert.equal(
    (
      await handleRequest(
        new Request("https://site.example.org/trim", { headers: identity }),
        env,
        "",
      )
    ).status,
    404,
  );
});
