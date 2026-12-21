#!/usr/bin/env node
import process from "node:process";

const baseUrl = new URL(process.env.FTREE_HEALTH_BASE_URL ?? "http://127.0.0.1:3100");
const timeoutMs = Number(process.env.FTREE_HEALTH_TIMEOUT_MS ?? 5000);

if (!["127.0.0.1", "localhost", "::1"].includes(baseUrl.hostname)) {
  console.error("REFUSED: health smoke checks are restricted to loopback hosts.");
  process.exit(2);
}
if (!["http:", "https:"].includes(baseUrl.protocol)) {
  console.error("REFUSED: unsupported URL protocol.");
  process.exit(2);
}
if (!Number.isInteger(timeoutMs) || timeoutMs < 250 || timeoutMs > 30000) {
  console.error("REFUSED: FTREE_HEALTH_TIMEOUT_MS must be an integer from 250 to 30000.");
  process.exit(2);
}

const checks = [
  {
    name: "liveness",
    path: "/health/live",
    status: 200,
    validate: (body) => body?.status === "ok" && body?.check === "liveness"
  },
  {
    name: "database-readiness",
    path: "/health/ready",
    status: 200,
    validate: (body) =>
      body?.status === "ok" &&
      body?.check === "readiness" &&
      body?.dependencies?.database === "connected"
  },
  {
    name: "github-oauth-start",
    path: "/auth/github",
    status: 302,
    validate: (_body, response) => {
      const location = response.headers.get("location") ?? "";
      return location.startsWith("https://github.com/login/oauth/authorize");
    }
  },
  {
    name: "protected-api-requires-auth",
    path: "/api/v1/me",
    status: 401,
    validate: (body) => body?.error !== undefined || body?.message !== undefined
  }
];

let failed = 0;
console.log(`FTREE local health smoke test: ${baseUrl.origin}`);
for (const check of checks) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(new URL(check.path, baseUrl), {
      method: "GET",
      redirect: "manual",
      signal: controller.signal,
      headers: { accept: "application/json" }
    });
    const raw = await response.text();
    let body = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = null;
    }
    const ok = response.status === check.status && check.validate(body, response);
    console.log(`${ok ? "PASS" : "FAIL"} ${check.name} expected=${check.status} actual=${response.status}`);
    if (!ok) failed += 1;
  } catch (error) {
    const reason = error?.name === "AbortError" ? "timeout" : "connection-error";
    console.log(`FAIL ${check.name} ${reason}`);
    failed += 1;
  } finally {
    clearTimeout(timer);
  }
}

console.log(`RESULT: ${checks.length - failed}/${checks.length} PASS; ${failed} FAIL`);
if (failed > 0) process.exit(1);
