export interface SiteEnv {
  AUDIOFLOW_API_URL?: string;
  AUDIOFLOW_API_TOKEN?: string;
}

const PAGE = "__AUDIOFLOW_PAGE__";
const json = (status: number, code: string) =>
  Response.json(
    { error: code, code },
    { status, headers: { "Cache-Control": "no-store" } },
  );

export async function handleRequest(
  request: Request,
  env: SiteEnv,
  page: string,
  upstreamFetch: (request: Request) => Promise<Response> = fetch,
) {
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/") {
    return new Response(page, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "same-origin",
      },
    });
  }
  const allowed =
    (request.method === "POST" &&
      ["/convert", "/trim"].includes(url.pathname)) ||
    (request.method === "GET" &&
      (url.pathname === "/health" ||
        /^\/progress\/[a-zA-Z0-9-]{8,64}$/.test(url.pathname)));
  if (!allowed) return json(404, "NOT_FOUND");
  // Sites supplies this identity after its owner-private access check.
  if (!request.headers.get("oai-authenticated-user-id"))
    return json(401, "AUTH_REQUIRED");
  if (!env.AUDIOFLOW_API_URL || !env.AUDIOFLOW_API_TOKEN)
    return json(503, "SERVICE_NOT_CONFIGURED");
  let origin: URL;
  try {
    origin = new URL(env.AUDIOFLOW_API_URL);
    if (
      origin.protocol !== "https:" ||
      origin.username ||
      origin.password ||
      origin.pathname !== "/" ||
      origin.search ||
      origin.hash
    )
      return json(503, "SERVICE_NOT_CONFIGURED");
  } catch {
    return json(503, "SERVICE_NOT_CONFIGURED");
  }
  const headers = new Headers({
    Authorization: "Bearer " + env.AUDIOFLOW_API_TOKEN,
  });
  for (const name of [
    "Content-Type",
    "X-Bitrate",
    "X-Conversion-Id",
    "X-Trim-Start",
    "X-Trim-End",
  ]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const init: RequestInit & { duplex?: "half" } = {
    method: request.method,
    headers,
    redirect: "manual",
    signal: request.signal,
  };
  if (request.body) {
    init.body = request.body;
    init.duplex = "half";
  }
  try {
    const response = await upstreamFetch(
      new Request(new URL(url.pathname, origin), init),
    );
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      return json(502, "UPSTREAM_UNAVAILABLE");
    }
    const resultHeaders = new Headers({
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    for (const name of ["Content-Type", "Content-Disposition"]) {
      const value = response.headers.get(name);
      if (value) resultHeaders.set(name, value);
    }
    return new Response(response.body, {
      status: response.status,
      headers: resultHeaders,
    });
  } catch {
    return json(502, "UPSTREAM_UNAVAILABLE");
  }
}

export default {
  fetch(request: Request, env: SiteEnv) {
    return handleRequest(request, env, PAGE);
  },
};
