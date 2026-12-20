import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { api } from "../src/server.ts";
import { checkAddress, Failure, parseLink } from "../src/download.ts";

test("rejects unsafe destinations", () => {
  for (const ip of [
    "127.0.0.1",
    "10.0.0.1",
    "169.254.169.254",
    "::1",
    "192.168.1.1",
  ])
    assert.throws(() => checkAddress(ip));
  checkAddress("8.8.8.8");
  for (const url of [
    "file:///tmp/test",
    "http://example.org",
    "https://user@example.org",
    "https://example.org:9000",
  ])
    assert.throws(() => parseLink(url));
});

test("converts a generated MP4 through the HTTP API", async (t) => {
  const input = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "sine=duration=1",
    "-movflags",
    "frag_keyframe+empty_moov",
    "-f",
    "mp4",
    "pipe:1",
  ]);
  const youtubeCalls: string[] = [];
  const server = api(
    async (url) => (url.pathname === "/tone.mp4" ? input : Buffer.from("bad")),
    async (url) => {
      youtubeCalls.push(url.href);
      if (url.searchParams.get("v") === "unavailable")
        throw new Failure(503, "yt-dlp unavailable", "YTDLP_UNAVAILABLE");
      return input;
    },
  ).listen(0, "127.0.0.1");
  t.after(() => {
    server.close();
  });
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const post = (path: string, bitrate: number) =>
    fetch("http://127.0.0.1:" + address.port + "/convert", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://example.org/" + path, bitrate }),
    });
  assert.equal((await post("tone.mp4", 99)).status, 400);
  assert.equal((await post("bad", 128)).status, 422);
  const upload = await fetch("http://127.0.0.1:" + address.port + "/convert", {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream", "X-Bitrate": "256" },
    body: new Uint8Array(input),
  });
  assert.equal(upload.status, 200);
  assert.equal(upload.headers.get("content-type"), "audio/mpeg");
  const result = await post("tone.mp4", 192);
  assert.equal(result.status, 200);
  const info = execFileSync(
    "ffprobe",
    ["-v", "error", "-show_streams", "-of", "json", "pipe:0"],
    { input: Buffer.from(await result.arrayBuffer()) },
  );
  const [audio] = JSON.parse(info.toString()).streams;
  assert.equal(audio.codec_name, "mp3");
  assert.equal(audio.bit_rate, "192000");

  const youtubePost = (url: string) =>
    fetch("http://127.0.0.1:" + address.port + "/convert", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, bitrate: 320 }),
    });
  const invalid = await youtubePost(
    "https://www.youtube.com/playlist?list=PLtest",
  );
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).code, "YOUTUBE_URL_INVALID");
  assert.equal(youtubeCalls.length, 0);

  const missingTool = await youtubePost("https://youtu.be/unavailable");
  assert.equal(missingTool.status, 503);
  assert.equal((await missingTool.json()).code, "YTDLP_UNAVAILABLE");

  const youtube = await youtubePost("https://youtu.be/aqz-KE-bpKQ?si=tracking");
  assert.equal(youtube.status, 200);
  const youtubeInfo = execFileSync(
    "ffprobe",
    ["-v", "error", "-show_streams", "-of", "json", "pipe:0"],
    {
      input: Buffer.from(await youtube.arrayBuffer()),
    },
  );
  const [youtubeAudio] = JSON.parse(youtubeInfo.toString()).streams;
  assert.equal(youtubeAudio.codec_name, "mp3");
  assert.equal(youtubeAudio.bit_rate, "320000");
  assert.deepEqual(youtubeCalls, [
    "https://www.youtube.com/watch?v=unavailable",
    "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
  ]);
});
