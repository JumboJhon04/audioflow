import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Failure } from "./download.ts";

export function validateTrimRange(start: number, end: number) {
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    end - start < 0.1 - 0.000001
  )
    throw new Failure(400, "Invalid trim range", "INVALID_TRIM_RANGE");
}

export async function trimAudio(
  data: Buffer,
  start: number,
  end: number,
  signal: AbortSignal,
) {
  validateTrimRange(start, end);
  if (data.length > 48 * 1024 * 1024)
    throw new Failure(413, "MP3 exceeds 48 MiB");
  signal.throwIfAborted();
  const dir = await mkdtemp(join(tmpdir(), "audioflow-trim-"));
  try {
    const input = join(dir, "original.mp3");
    await writeFile(input, data, { signal });
    const options = {
      encoding: "buffer" as const,
      signal,
      killSignal: "SIGKILL" as const,
      windowsHide: true,
    };
    const { stdout: info } = await promisify(execFile)(
      "ffprobe",
      [
        "-v",
        "error",
        "-protocol_whitelist",
        "file",
        "-f",
        "mp3",
        "-show_entries",
        "format=duration:stream=codec_name",
        "-of",
        "json",
        input,
      ],
      { ...options, maxBuffer: 16384 },
    );
    const metadata = JSON.parse(info.toString());
    const duration = Number(metadata.format?.duration);
    if (
      !Number.isFinite(duration) ||
      !metadata.streams?.some(
        (stream: { codec_name: string }) => stream.codec_name === "mp3",
      )
    )
      throw new Failure(422, "Expected MP3 audio", "INVALID_TRIM_AUDIO");
    if (start >= duration || end > duration + 0.05)
      throw new Failure(
        400,
        "Trim range exceeds audio duration",
        "INVALID_TRIM_RANGE",
      );
    signal.throwIfAborted();
    const { stdout } = await promisify(execFile)(
      "ffmpeg",
      [
        "-nostdin",
        "-v",
        "error",
        "-protocol_whitelist",
        "file",
        "-f",
        "mp3",
        "-i",
        input,
        "-ss",
        start.toFixed(3),
        "-t",
        (Math.min(end, duration) - start).toFixed(3),
        "-map",
        "0:a:0",
        "-map_metadata",
        "-1",
        "-c:a",
        "copy",
        "-f",
        "mp3",
        "pipe:1",
      ],
      { ...options, maxBuffer: 48 * 1024 * 1024 },
    );
    if (!stdout.length)
      throw new Failure(422, "Empty trim result", "INVALID_TRIM_AUDIO");
    return stdout;
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    if (error instanceof Failure) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT")
      throw new Failure(
        500,
        "FFmpeg or ffprobe unavailable",
        "TRIM_TOOLS_UNAVAILABLE",
      );
    if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
      throw new Failure(413, "Trim result exceeds limits");
    throw new Failure(422, "Cannot read MP3 audio", "INVALID_TRIM_AUDIO");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
