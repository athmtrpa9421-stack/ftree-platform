import test from "node:test";
import assert from "node:assert/strict";
import { buildApp } from "../src/app.js";

test("liveness endpoint returns an OK response", async () => {
  const app = buildApp({ logger: false });
  try {
    const response = await app.inject({ method: "GET", url: "/health/live" });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), {
      status: "ok",
      service: "ftree-backend",
      check: "liveness"
    });
  } finally {
    await app.close();
  }
});

test("readiness endpoint returns 503 while the database is not configured", async () => {
  const app = buildApp({ logger: false });
  try {
    const response = await app.inject({ method: "GET", url: "/health/ready" });
    assert.equal(response.statusCode, 503);
    assert.deepEqual(response.json(), {
      status: "not_ready",
      service: "ftree-backend",
      check: "readiness",
      dependencies: { database: "not-configured" }
    });
  } finally {
    await app.close();
  }
});


test("readiness returns 503 when a configured database becomes unavailable while liveness stays healthy", async () => {
  const app = buildApp({
    logger: false,
    healthDatabaseCheck: async () => {
      throw new Error("synthetic database outage");
    }
  });
  try {
    const readiness = await app.inject({ method: "GET", url: "/health/ready" });
    assert.equal(readiness.statusCode, 503);
    assert.deepEqual(readiness.json(), {
      status: "not_ready",
      service: "ftree-backend",
      check: "readiness",
      dependencies: { database: "unavailable" }
    });

    const liveness = await app.inject({ method: "GET", url: "/health/live" });
    assert.equal(liveness.statusCode, 200);
    assert.deepEqual(liveness.json(), {
      status: "ok",
      service: "ftree-backend",
      check: "liveness"
    });
  } finally {
    await app.close();
  }
});
