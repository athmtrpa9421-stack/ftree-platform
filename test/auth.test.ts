import assert from "node:assert/strict";
import test from "node:test";
import { buildApp } from "../src/app.js";
import { AuthenticationError, type JwtVerifier } from "../src/auth/jwt.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";

function verifierFor(token: string): JwtVerifier {
  return async (received) => {
    if (received !== token) throw new AuthenticationError();
    return { id: USER_ID, issuer: "https://identity.example.test/", audience: "ftree-api" };
  };
}

test("protected identity endpoint rejects requests without a bearer token", async () => {
  const app = buildApp({ authVerifier: verifierFor("valid-token") });
  const response = await app.inject({ method: "GET", url: "/api/v1/me" });
  assert.equal(response.statusCode, 401);
  await app.close();
});

test("protected identity endpoint accepts a verified bearer token", async () => {
  const app = buildApp({ authVerifier: verifierFor("valid-token") });
  const response = await app.inject({
    method: "GET",
    url: "/api/v1/me",
    headers: { authorization: "Bearer valid-token", "x-user-id": "22222222-2222-4222-8222-222222222222" },
    query: { user_id: "33333333-3333-4333-8333-333333333333" }
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().user.id, USER_ID);
  await app.close();
});

test("protected identity endpoint rejects invalid bearer tokens", async () => {
  const app = buildApp({ authVerifier: verifierFor("valid-token") });
  const response = await app.inject({
    method: "GET",
    url: "/api/v1/me",
    headers: { authorization: "Bearer wrong-token" }
  });
  assert.equal(response.statusCode, 401);
  await app.close();
});

test("protected identity endpoint stays unavailable until a trusted issuer is configured", async () => {
  const app = buildApp({ authVerifier: undefined });
  const response = await app.inject({
    method: "GET",
    url: "/api/v1/me",
    headers: { authorization: "Bearer any-token" }
  });
  assert.equal(response.statusCode, 503);
  await app.close();
});
