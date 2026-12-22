import type { ServerResponse } from "node:http";

export type Progress = {
  stage: "uploading" | "downloading" | "converting" | "done" | "error";
  percent?: number;
};
export type Reporter = (progress: Progress) => void;
export class ProgressHub {
  channels = new Map<string, { res: ServerResponse; timer: NodeJS.Timeout }>();
  connect(id: string, res: ServerResponse) {
    if (this.channels.size >= 8 || this.channels.has(id)) {
      res.writeHead(429).end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
    });
    res.write(": connected\n\n");
    const timer = setTimeout(() => res.end(), 75000);
    timer.unref();
    this.channels.set(id, { res, timer });
    res.on("close", () => {
      clearTimeout(timer);
      this.channels.delete(id);
    });
  }
  report(id: string | undefined, progress: Progress) {
    const channel = id && this.channels.get(id);
    if (!channel || channel.res.writableLength > 16384) return;
    channel.res.write("data: " + JSON.stringify(progress) + "\n\n");
    if (["done", "error"].includes(progress.stage)) channel.res.end();
  }
}
