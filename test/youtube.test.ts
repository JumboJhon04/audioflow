import { test } from "node:test";
import assert from "node:assert/strict";
import { Failure, parseLink } from "../src/download.ts";
import { downloadYouTube, parseYouTubeLink } from "../src/youtube.ts";

const id = "aqz-KE-bpKQ";
const canonical = "https://www.youtube.com/watch?v=" + id;

test("normalizes single YouTube videos without forwarding playlist or tracking parameters", () => {
  for (const url of [
    canonical + "&list=ignored&t=50",
    "https://youtu.be/" + id + "?si=tracking",
    "https://m.youtube.com/watch?v=" + id,
    "https://music.youtube.com/watch?v=" + id,
    "https://youtube.com/shorts/" + id,
    "https://www.youtube.com/embed/" + id,
    "https://www.youtube.com/live/" + id,
  ])
    assert.equal(parseYouTubeLink(parseLink(url))?.href, canonical);
  for (const url of [
    "https://www.youtube.com/playlist?list=PLtest",
    "https://www.youtube.com/@blender",
    "https://youtu.be/invalid",
    "https://www.youtube.com/watch?v=" + id + "%0A--exec",
    "https://www.youtube.com/shorts/" + id + "/extra",
  ])
    assert.throws(
      () => parseYouTubeLink(parseLink(url)),
      (error: unknown) =>
        error instanceof Failure && error.code === "YOUTUBE_URL_INVALID",
    );
  assert.equal(
    parseYouTubeLink(parseLink("https://example.org/audio.mp4")),
    undefined,
  );
  assert.equal(
    parseYouTubeLink(
      parseLink("https://youtube.com.example.org/watch?v=" + id),
    ),
    undefined,
  );
});

test("runs the restricted YouTube downloader and forwards its cancellation signal", async () => {
  const signal = AbortSignal.timeout(10000);
  const media = Buffer.from("test audio");
  const result = await downloadYouTube(
    new URL("https://youtu.be/" + id),
    signal,
    async (_command, args, options) => {
      assert.equal(args.at(-1), canonical);
      assert.equal(args.at(-2), "--");
      assert.equal(args[args.indexOf("--use-extractors") + 1], "youtube");
      assert.equal(args[args.indexOf("--output") + 1], "-");
      assert.equal(
        args[args.indexOf("--format") + 1],
        "bestaudio[ext=m4a][protocol=https]",
      );
      assert(args.includes("--ignore-config"));
      assert(args.includes("--no-plugin-dirs"));
      assert(args.includes("--no-playlist"));
      assert.equal(options.signal, signal);
      assert.equal(options.maxBuffer, 32 * 1024 * 1024);
      assert.notEqual(options.shell, true);
      return { stdout: media };
    },
  );
  assert.equal(result.data, media);
});

test("reports unavailable tools, oversized downloads and skipped videos", async () => {
  const signal = AbortSignal.timeout(10000);
  for (const [code, status, expected] of [
    ["ENOENT", 503, "YTDLP_UNAVAILABLE"],
    ["ERR_CHILD_PROCESS_STDIO_MAXBUFFER", 413, "INPUT_TOO_LARGE"],
    ["OTHER", 422, "YOUTUBE_UNAVAILABLE"],
  ] as const) {
    await assert.rejects(
      downloadYouTube(new URL(canonical), signal, async () => {
        throw Object.assign(new Error("downloader failed"), { code });
      }),
      (error: unknown) =>
        error instanceof Failure &&
        error.status === status &&
        error.code === expected,
    );
  }
  await assert.rejects(
    downloadYouTube(new URL(canonical), signal, async () => ({
      stdout: Buffer.alloc(0),
    })),
    (error: unknown) =>
      error instanceof Failure && error.code === "YOUTUBE_UNAVAILABLE",
  );
  await assert.rejects(
    downloadYouTube(new URL("https://example.org/audio.mp4"), signal),
    (error: unknown) => error instanceof Failure && error.status === 400,
  );
});
