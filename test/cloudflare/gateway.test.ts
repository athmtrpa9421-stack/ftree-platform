import assert from "node:assert/strict";
import test from "node:test";
import { createCloudflareApiGateway } from "../../src/cloudflare/gateway.js";

const env = { FTREE_API_ORIGIN: "https://ftree-api.example.test" };

test("proxies an API request to the fixed HTTPS origin and preserves path/query", async () => {
  let receivedUrl = "";
  let receivedInit: RequestInit | undefined;
  const gateway = createCloudflareApiGateway({
    fetchImpl: async (input, init) => {
      receivedUrl = String(input);
      receivedInit = init;
      return new Response(JSON.stringify({ ok: true }), {
        status: 201,
        headers: { "content-type": "application/json", "x-backend": "fastify" }
      });
    }
  });
  const response = await gateway.fetch(new Request(
    "https://gateway.example/api/v1/resources?limit=5",
    { method: "GET", headers: { authorization: "Bearer test-token" } }
  ), env);

  assert.equal(receivedUrl, "https://ftree-api.example.test/api/v1/resources?limit=5");
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("x-backend"), "fastify");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal((receivedInit?.headers as Headers).get("authorization"), "Bearer test-token");
});

test("removes hop-by-hop and untrusted identity headers but sets trusted forwarding headers", async () => {
  let sentHeaders: Headers | undefined;
  const gateway = createCloudflareApiGateway({
    fetchImpl: async (_input, init) => {
      sentHeaders = init?.headers as Headers;
      return new Response("ok");
    }
  });
  await gateway.fetch(new Request("https://gateway.example/api/v1/me", {
    headers: {
      connection: "x-remove-me",
      "x-remove-me": "bad",
      "cf-access-jwt-assertion": "untrusted",
      "x-user-id": "attacker",
      "x-forwarded-for": "spoofed",
      "cf-connecting-ip": "203.0.113.10"
    }
  }), env);

  assert.equal(sentHeaders?.has("connection"), false);
  assert.equal(sentHeaders?.has("x-remove-me"), false);
  assert.equal(sentHeaders?.has("cf-access-jwt-assertion"), false);
  assert.equal(sentHeaders?.has("x-user-id"), false);
  assert.equal(sentHeaders?.get("x-forwarded-for"), "203.0.113.10");
  assert.equal(sentHeaders?.get("x-forwarded-host"), "gateway.example");
  assert.equal(sentHeaders?.get("x-forwarded-proto"), "https");
});

test("rejects absent, HTTP, credentialed, localhost and IP-literal upstream origins", async () => {
  const gateway = createCloudflareApiGateway({ fetchImpl: async () => {
    throw new Error("fetch must not be called");
  } });
  for (const FTREE_API_ORIGIN of [
    undefined,
    "http://ftree-api.example.test",
    "https://user:pass@ftree-api.example.test",
    "https://localhost",
    "https://127.0.0.1"
  ]) {
    const response = await gateway.fetch(
      new Request("https://gateway.example/api/v1/me"),
      { FTREE_API_ORIGIN }
    );
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "upstream_not_configured" });
  }
});

test("does not act as an open proxy for paths outside /api/v1", async () => {
  const gateway = createCloudflareApiGateway({ fetchImpl: async () => {
    throw new Error("fetch must not be called");
  } });
  const response = await gateway.fetch(
    new Request("https://gateway.example/https://attacker.example/"),
    env
  );
  assert.equal(response.status, 404);
});

test("rejects unsupported methods and encoded path separators", async () => {
  const gateway = createCloudflareApiGateway({ fetchImpl: async () => new Response("unexpected") });
  const methodResponse = await gateway.fetch(
    new Request("https://gateway.example/api/v1/resources", { method: "BREW" }),
    env
  );
  assert.equal(methodResponse.status, 405);

  const pathResponse = await gateway.fetch(
    new Request("https://gateway.example/api/v1/a%2fb"),
    env
  );
  assert.equal(pathResponse.status, 400);
});

test("enforces the body limit even when content-length is absent", async () => {
  let fetchCalled = false;
  const gateway = createCloudflareApiGateway({
    maxBodyBytes: 4,
    fetchImpl: async () => {
      fetchCalled = true;
      return new Response("unexpected");
    }
  });
  const response = await gateway.fetch(new Request("https://gateway.example/api/v1/write", {
    method: "POST",
    body: "12345",
    headers: { "content-type": "text/plain" }
  }), env);
  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), { error: "request_body_too_large" });
  assert.equal(fetchCalled, false);
});

test("preserves request body and upstream status while disabling redirects", async () => {
  let requestBody = "";
  let redirectMode = "";
  const gateway = createCloudflareApiGateway({
    fetchImpl: async (_input, init) => {
      requestBody = new TextDecoder().decode(init?.body as ArrayBuffer);
      redirectMode = String(init?.redirect);
      return new Response("created", { status: 202 });
    }
  });
  const response = await gateway.fetch(new Request("https://gateway.example/api/v1/items", {
    method: "POST",
    body: JSON.stringify({ title: "test" }),
    headers: { "content-type": "application/json" }
  }), env);
  assert.equal(requestBody, JSON.stringify({ title: "test" }));
  assert.equal(redirectMode, "manual");
  assert.equal(response.status, 202);
  assert.equal(await response.text(), "created");
});

test("returns 502 when the configured upstream cannot be reached", async () => {
  const gateway = createCloudflareApiGateway({
    fetchImpl: async () => { throw new Error("network failure"); }
  });
  const response = await gateway.fetch(
    new Request("https://gateway.example/api/v1/me"),
    env
  );
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: "upstream_unavailable" });
});
