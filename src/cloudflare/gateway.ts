const MAX_BODY_BYTES = 1_048_576;
const ALLOWED_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const HOP_BY_HOP_HEADERS = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade"
]);
const UNTRUSTED_IDENTITY_HEADERS = new Set([
  "cf-access-jwt-assertion", "cf-access-authenticated-user-email",
  "x-authenticated-user", "x-user-id", "x-forwarded-for",
  "x-forwarded-host", "x-forwarded-proto", "x-real-ip", "host"
]);

export interface CloudflareGatewayEnv {
  readonly FTREE_API_ORIGIN?: string;
}

export interface GatewayDependencies {
  readonly fetchImpl?: typeof fetch;
  readonly maxBodyBytes?: number;
}

function jsonError(error: string, status: number): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}

function getTrustedOrigin(value: string | undefined): URL | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (
      url.protocol !== "https:" ||
      url.username !== "" ||
      url.password !== "" ||
      url.pathname !== "/" ||
      url.search !== "" ||
      url.hash !== "" ||
      (url.port !== "" && url.port !== "443") ||
      !host.includes(".") ||
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      /^\d+(?:\.\d+){3}$/.test(host) ||
      host.startsWith("[")
    ) return null;
    return url;
  } catch {
    return null;
  }
}

function getConnectionHeaderTokens(headers: Headers): Set<string> {
  return new Set((headers.get("connection") ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean));
}

function copySafeHeaders(source: Headers, response = false): Headers {
  const blocked = new Set([
    ...HOP_BY_HOP_HEADERS,
    ...getConnectionHeaderTokens(source)
  ]);
  if (!response) {
    for (const name of UNTRUSTED_IDENTITY_HEADERS) blocked.add(name);
  }
  const result = new Headers();
  source.forEach((value, name) => {
    if (!blocked.has(name.toLowerCase())) result.append(name, value);
  });
  return result;
}

async function readBoundedBody(request: Request, limit: number): Promise<ArrayBuffer | null> {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel("request_body_too_large");
        throw new RangeError("request_body_too_large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (total === 0) return null;
  const body = new ArrayBuffer(total);
  const view = new Uint8Array(body);
  let offset = 0;
  for (const chunk of chunks) {
    view.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/**
 * Architecture A: a narrowly scoped Cloudflare API Gateway for the existing
 * Fastify service. The upstream is operator-configured, HTTPS-only and never
 * derived from request input. This module does not create DB connections.
 */
export function createCloudflareApiGateway(dependencies: GatewayDependencies = {}) {
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const maxBodyBytes = dependencies.maxBodyBytes ?? MAX_BODY_BYTES;

  return {
    async fetch(request: Request, env: CloudflareGatewayEnv): Promise<Response> {
      const incoming = new URL(request.url);

      if (incoming.pathname === "/health/live") {
        if (request.method !== "GET" && request.method !== "HEAD") {
          return jsonError("method_not_allowed", 405);
        }
        return new Response(request.method === "HEAD" ? null : JSON.stringify({
          status: "ok",
          service: "ftree-cloudflare-api-gateway",
          check: "liveness"
        }), {
          status: 200,
          headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
        });
      }

      if (!(incoming.pathname === "/api/v1" || incoming.pathname.startsWith("/api/v1/"))) {
        return jsonError("not_found", 404);
      }
      if (!ALLOWED_METHODS.has(request.method)) {
        return jsonError("method_not_allowed", 405);
      }
      if (incoming.pathname.includes("\\") || /%(?:2f|5c)/i.test(incoming.pathname)) {
        return jsonError("invalid_path", 400);
      }

      const origin = getTrustedOrigin(env.FTREE_API_ORIGIN);
      if (!origin) return jsonError("upstream_not_configured", 503);

      const declaredLength = request.headers.get("content-length");
      if (declaredLength !== null) {
        const parsedLength = Number(declaredLength);
        if (!Number.isSafeInteger(parsedLength) || parsedLength < 0) {
          return jsonError("invalid_content_length", 400);
        }
        if (parsedLength > maxBodyBytes) return jsonError("request_body_too_large", 413);
      }

      let body: ArrayBuffer | null = null;
      if (request.method !== "GET" && request.method !== "HEAD") {
        try {
          body = await readBoundedBody(request, maxBodyBytes);
        } catch (error) {
          if (error instanceof RangeError) return jsonError("request_body_too_large", 413);
          return jsonError("request_body_unreadable", 400);
        }
      }

      const upstreamUrl = new URL(origin.origin);
      upstreamUrl.pathname = incoming.pathname;
      upstreamUrl.search = incoming.search;

      const headers = copySafeHeaders(request.headers);
      headers.set("x-forwarded-host", incoming.host);
      headers.set("x-forwarded-proto", "https");
      const clientIp = request.headers.get("cf-connecting-ip");
      if (clientIp && clientIp.length <= 64 && !/[\r\n]/.test(clientIp)) {
        headers.set("x-forwarded-for", clientIp);
      }

      try {
        const upstream = await fetchImpl(upstreamUrl, {
          method: request.method,
          headers,
          ...(body ? { body } : {}),
          redirect: "manual"
        });
        const responseHeaders = copySafeHeaders(upstream.headers, true);
        responseHeaders.set("cache-control", "no-store");
        return new Response(request.method === "HEAD" || upstream.status === 204 || upstream.status === 304
          ? null
          : upstream.body, {
          status: upstream.status,
          statusText: upstream.statusText,
          headers: responseHeaders
        });
      } catch {
        return jsonError("upstream_unavailable", 502);
      }
    }
  };
}
