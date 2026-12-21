import assert from "node:assert/strict";
import test from "node:test";
import { createCloudflareWorker } from "../../src/cloudflare/worker.js";

const request = (path = "/api/admin/session", token = "signed-access-jwt") => new Request(
  `https://ftree.example${path}`,
  { headers: { "cf-access-jwt-assertion": token } }
);
const team = { ACCESS_TEAM_DOMAIN: "https://team.example.cloudflareaccess.com/" };
const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

test("provides a public liveness endpoint without touching the database", async () => {
  const worker = createCloudflareWorker();
  const response = await worker.fetch(new Request("https://ftree.example/health/live"), {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    status: "ok",
    service: "ftree-cloudflare-adapter",
    check: "liveness"
  });
});

test("fails closed when Cloudflare Access is not configured", async () => {
  const worker = createCloudflareWorker();
  const response = await worker.fetch(request("/api/admin/session", "untrusted"), {});
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "access_not_configured" });
});

test("requires the Access assertion header", async () => {
  const worker = createCloudflareWorker({
    verifyAccessToken: async () => ({ subject: "subject" })
  });
  const response = await worker.fetch(
    new Request("https://ftree.example/api/admin/session"),
    {}
  );
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "unauthorized" });
});

test("fails closed when an authenticated external identity has no FTREE mapping", async () => {
  let lookup: unknown;
  const worker = createCloudflareWorker({
    verifyAccessToken: async (token) => {
      assert.equal(token, "signed-access-jwt");
      return { subject: "cloudflare-subject", email: "admin@example.test" };
    },
    resolveIdentity: async (identity) => {
      lookup = identity;
      return null;
    }
  });
  const response = await worker.fetch(request(), team);
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "identity_not_mapped" });
  assert.deepEqual(lookup, {
    provider: "cloudflare_access",
    issuer: "https://team.example.cloudflareaccess.com",
    subject: "cloudflare-subject"
  });
});

test("admin session reports mapping status without exposing external identity as a tenant ID", async () => {
  const worker = createCloudflareWorker({
    verifyAccessToken: async () => ({
      subject: "cloudflare-subject",
      email: "admin@example.test",
      cloudflareUserUuid: "cf-user-uuid"
    }),
    resolveIdentity: async () => USER_ID
  });
  const response = await worker.fetch(request(), team);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    authenticated: true,
    identityProvider: "cloudflare_access",
    databaseIdentityMapping: "verified"
  });
});

test("GET /api/v1/me enters the RLS transaction only after identity mapping", async () => {
  const calls: unknown[] = [];
  const worker = createCloudflareWorker({
    verifyAccessToken: async () => ({ subject: "cloudflare-subject" }),
    resolveIdentity: async () => USER_ID,
    verifyTenantContext: async (pool, userId, loginRole) => {
      calls.push({ pool, userId, loginRole });
    }
  });
  const response = await worker.fetch(request("/api/v1/me"), {
    ...team,
    DATABASE_LOGIN_ROLE: "ftree_app_login"
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    authenticated: true,
    identityProvider: "cloudflare_access",
    user: { id: USER_ID },
    tenantContext: "verified"
  });
  assert.deepEqual(calls, [{
    pool: undefined,
    userId: USER_ID,
    loginRole: "ftree_app_login"
  }]);
});

test("GET /api/v1/me fails closed when Hyperdrive is not configured", async () => {
  const worker = createCloudflareWorker({
    verifyAccessToken: async () => ({ subject: "cloudflare-subject" }),
    resolveIdentity: async () => USER_ID
  });
  const response = await worker.fetch(request("/api/v1/me"), team);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "database_not_configured" });
});

test("GET /api/v1/me fails closed when the RLS transaction cannot be verified", async () => {
  const worker = createCloudflareWorker({
    verifyAccessToken: async () => ({ subject: "cloudflare-subject" }),
    resolveIdentity: async () => USER_ID,
    verifyTenantContext: async () => {
      throw new Error("RLS context verification failed");
    }
  });
  const response = await worker.fetch(request("/api/v1/me"), team);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "tenant_database_access_unavailable" });
});

test("does not fall back to email when identity mapping lookup fails", async () => {
  const worker = createCloudflareWorker({
    verifyAccessToken: async () => ({
      subject: "cloudflare-subject",
      email: "admin@example.test"
    }),
    resolveIdentity: async () => {
      throw new Error("mapping database unavailable");
    }
  });
  const response = await worker.fetch(request(), team);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "identity_mapping_unavailable" });
});

test("rejects unsupported HTTP methods", async () => {
  const worker = createCloudflareWorker();
  const response = await worker.fetch(
    new Request("https://ftree.example/api/v1/me", { method: "POST" }),
    {}
  );
  assert.equal(response.status, 405);
});

test("returns not found for routes not implemented by the adapter", async () => {
  const worker = createCloudflareWorker();
  const response = await worker.fetch(new Request("https://ftree.example/api/v1/not-built"), {});
  assert.equal(response.status, 404);
});
