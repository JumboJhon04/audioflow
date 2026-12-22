import type { Reporter } from "./progress.ts";
import { resolve4 } from "node:dns/promises";
import { get } from "node:https";
import type { IncomingMessage } from "node:http";
import ipaddr from "ipaddr.js";

export class Failure extends Error {
  declare status: number;
  declare code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function parseLink(value: unknown) {
  if (typeof value !== "string" || !URL.canParse(value))
    throw new Failure(400, "Invalid URL");
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.hostname.includes(":")
  )
    throw new Failure(400, "Expected a direct HTTPS URL on port 443");
  return url;
}

export function checkAddress(address: string) {
  if (
    !ipaddr.IPv4.isValid(address) ||
    ipaddr.parse(address).range() !== "unicast"
  )
    throw new Failure(400, "Public IPv4 required");
}

export async function download(
  url: URL,
  signal: AbortSignal,
  report: Reporter = () => {},
) {
  const [address] = ipaddr.IPv4.isValid(url.hostname)
    ? [url.hostname]
    : await resolve4(url.hostname);
  checkAddress(address);
  // Pin the checked address while preserving the original hostname for TLS.
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    get(
      url,
      {
        signal,
        agent: false,
        family: 4,
        lookup: (_host, _options, done) => done(null, address, 4),
      },
      resolve,
    ).on("error", reject);
  });
  if (response.statusCode !== 200) {
    response.destroy();
    throw new Failure(422, "Expected a direct link without redirects");
  }
  const total = Number(response.headers["content-length"]);
  let lastPercent = -1;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > 32 * 1024 * 1024)
      throw new Failure(413, "Maximum input is 32 MiB");
    chunks.push(chunk);
    const percent =
      total > 0 ? Math.min(100, Math.floor((size / total) * 100)) : undefined;
    if (percent !== lastPercent) {
      report({ stage: "downloading", percent });
      lastPercent = percent ?? -1;
    }
  }
  return Buffer.concat(chunks);
}
