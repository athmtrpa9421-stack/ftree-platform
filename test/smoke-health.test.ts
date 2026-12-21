import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

const script = "scripts/smoke-health.mjs";

async function withMockApi(
  readinessStatus: number,
  run: (baseUrl: string) => Promise<void>
): Promise<void> {
  const server: Server = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    if (request.url === "/health/live") {
      response.writeHead(200).end(JSON.stringify({ status: "ok", check: "liveness" }));
      return;
    }
    if (request.url === "/health/ready") {
      response.writeHead(readinessStatus).end(JSON.stringify({
        status: readinessStatus === 200 ? "ok" : "not_ready",
        check: "readiness",
        dependencies: { database: readinessStatus === 200 ? "connected" : "unavailable" }
      }));
      return;
    }
    if (request.url === "/auth/github") {
      response.writeHead(302, {
        location: "https://github.com/login/oauth/authorize?client_id=synthetic"
      }).end();
      return;
    }
    if (request.url === "/api/v1/me") {
      response.writeHead(401).end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    response.writeHead(404).end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve())
    );
  }
}

function executeSmoke(baseUrl: string, extraEnv: Record<string, string> = {}) {
  return new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [script], {
      env: {
        ...process.env,
        FTREE_HEALTH_BASE_URL: baseUrl,
        ...extraEnv
      },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => output += chunk);
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => output += chunk);
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, output }));
  });
}

test("health smoke script passes all expected local API checks", async () => {
  await withMockApi(200, async (baseUrl) => {
    const result = await executeSmoke(baseUrl);
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /RESULT: 4\/4 PASS; 0 FAIL/);
  });
});

test("health smoke script fails when database readiness is unavailable", async () => {
  await withMockApi(503, async (baseUrl) => {
    const result = await executeSmoke(baseUrl);
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /FAIL database-readiness expected=200 actual=503/);
    assert.match(result.output, /RESULT: 3\/4 PASS; 1 FAIL/);
  });
});

test("health smoke script refuses non-loopback targets and invalid timeout values", async () => {
  const remote = await executeSmoke("https://example.com");
  assert.equal(remote.code, 2);
  assert.match(remote.output, /restricted to loopback hosts/);

  const invalidTimeout = await executeSmoke("http://127.0.0.1:3100", {
    FTREE_HEALTH_TIMEOUT_MS: "50"
  });
  assert.equal(invalidTimeout.code, 2);
  assert.match(invalidTimeout.output, /must be an integer from 250 to 30000/);
});
