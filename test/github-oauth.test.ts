import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import {
  createGitHubSessionVerifier,
  getSessionCookieToken,
  registerGitHubOAuthRoutes,
  type GitHubOAuthConfig
} from "../src/auth/github-oauth.js";

const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const config: GitHubOAuthConfig = {
  clientId: "test-client-id",
  clientSecret: "test-client-secret",
  redirectUri: "http://127.0.0.1:3100/auth/github/callback",
  stateSecret: "state-secret-for-tests-32-bytes-minimum",
  sessionSecret: "session-secret-for-tests-32-bytes-minimum",
  secureCookies: false
};

test("GitHub OAuth start issues a high-entropy state cookie and redirects with state", async () => {
  const app = Fastify();
  await app.register(registerGitHubOAuthRoutes, {
    config,
    resolveIdentity: async () => USER_ID,
    fetchImpl: fetch
  });
  const response = await app.inject({ method: "GET", url: "/auth/github" });
  assert.equal(response.statusCode, 302);
  const location = new URL(response.headers.location!);
  assert.equal(location.origin + location.pathname, "https://github.com/login/oauth/authorize");
  assert.equal(location.searchParams.get("client_id"), config.clientId);
  assert.equal(location.searchParams.get("redirect_uri"), config.redirectUri);
  assert.equal(location.searchParams.get("allow_signup"), "false");
  assert.equal(location.searchParams.get("state")?.length, 43);
  assert.match(String(response.headers["set-cookie"]), /HttpOnly/);
  assert.match(String(response.headers["set-cookie"]), /SameSite=Lax/);
  await app.close();
});

test("GitHub OAuth callback rejects missing or mismatched state before network access", async () => {
  let fetchCalled = false;
  const app = Fastify();
  await app.register(registerGitHubOAuthRoutes, {
    config,
    resolveIdentity: async () => USER_ID,
    fetchImpl: async () => { fetchCalled = true; throw new Error("unexpected network"); }
  });
  const response = await app.inject({
    method: "GET",
    url: "/auth/github/callback?code=one&state=attacker",
    headers: { cookie: "ftree_github_oauth_state=wrong.mac" }
  });
  assert.equal(response.statusCode, 400);
  assert.equal(fetchCalled, false);
  await app.close();
});

test("GitHub OAuth callback exchanges code, resolves only explicit mapping and issues FTREE session", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  let resolveArgs: unknown[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === "https://github.com/login/oauth/access_token") {
      return new Response(JSON.stringify({ access_token: "mock-github-access-token" }), {
        status: 200, headers: { "content-type": "application/json" }
      });
    }
    if (url === "https://api.github.com/user") {
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer mock-github-access-token");
      return new Response(JSON.stringify({ id: 1234567, email: "must-not-be-used@example.test" }), {
        status: 200, headers: { "content-type": "application/json" }
      });
    }
    throw new Error("unexpected URL");
  };
  const app = Fastify();
  await app.register(registerGitHubOAuthRoutes, {
    config,
    resolveIdentity: async (...args) => { resolveArgs = args; return USER_ID; },
    fetchImpl
  });
  const start = await app.inject({ method: "GET", url: "/auth/github" });
  const authorize = new URL(start.headers.location!);
  const state = authorize.searchParams.get("state")!;
  const stateCookie = String(start.headers["set-cookie"]).split(";")[0];
  const callback = await app.inject({
    method: "GET",
    url: `/auth/github/callback?code=mock-code&state=${encodeURIComponent(state)}`,
    headers: { cookie: stateCookie }
  });
  assert.equal(callback.statusCode, 302);
  assert.equal(callback.headers.location, "/app/");
  assert.deepEqual(resolveArgs, ["github", "https://github.com", "1234567"]);
  assert.equal(calls.length, 2);
  const setCookie = callback.headers["set-cookie"];
  assert.ok(Array.isArray(setCookie));
  const sessionCookie = setCookie.find((value) => value.startsWith("ftree_session="))!;
  const sessionToken = getSessionCookieToken(sessionCookie.split(";")[0].replace(/^/, ""));
  assert.ok(sessionToken);
  const user = await createGitHubSessionVerifier(config.sessionSecret)(sessionToken!);
  assert.equal(user.id, USER_ID);
  assert.equal(user.issuer, "https://ftree.local/auth/github");
  assert.equal(new Headers(calls[0].init?.headers).get("accept"), "application/json");
  assert.doesNotMatch(JSON.stringify(callback.headers), /mock-github-access-token/);
  await app.close();
});

test("GitHub OAuth refuses to auto-create or email-link an unmapped user", async () => {
  const app = Fastify();
  await app.register(registerGitHubOAuthRoutes, {
    config,
    resolveIdentity: async () => null,
    fetchImpl: async (input) => String(input).includes("access_token")
      ? new Response(JSON.stringify({ access_token: "token" }), { status: 200 })
      : new Response(JSON.stringify({ id: 1234567, email: "same@example.test" }), { status: 200 })
  });
  const start = await app.inject({ method: "GET", url: "/auth/github" });
  const state = new URL(start.headers.location!).searchParams.get("state")!;
  const stateCookie = String(start.headers["set-cookie"]).split(";")[0];
  const response = await app.inject({
    method: "GET",
    url: `/auth/github/callback?code=mock-code&state=${encodeURIComponent(state)}`,
    headers: { cookie: stateCookie }
  });
  assert.equal(response.statusCode, 403);
  assert.equal(response.json().error, "github_identity_not_linked");
  assert.doesNotMatch(JSON.stringify(response.headers["set-cookie"] ?? []), /ftree_session=/);
  await app.close();
});

test("session verifier rejects short secrets and tampered tokens", async () => {
  assert.throws(() => createGitHubSessionVerifier("too-short"), /at least 32 bytes/);
  const verifier = createGitHubSessionVerifier(config.sessionSecret);
  await assert.rejects(verifier("not.a.jwt"), /Invalid or expired/);
});

test("GitHub OAuth endpoints fail closed when credentials are not configured", async () => {
  const app = Fastify();
  await app.register(registerGitHubOAuthRoutes, {
    config: null,
    resolveIdentity: async () => null
  });
  const response = await app.inject({ method: "GET", url: "/auth/github" });
  assert.equal(response.statusCode, 503);
  await app.close();
});


test("GitHub OAuth session cookie authenticates the FTREE /api/v1/me endpoint", async () => {
  const { buildApp } = await import("../src/app.js");
  const fetchImpl: typeof fetch = async (input) => String(input).includes("access_token")
    ? new Response(JSON.stringify({ access_token: "mock-token" }), { status: 200 })
    : new Response(JSON.stringify({ id: 7654321 }), { status: 200 });
  const app = buildApp({
    authVerifier: undefined,
    githubOAuth: config,
    githubIdentityResolver: async () => USER_ID,
    githubOAuthFetch: fetchImpl
  });
  const start = await app.inject({ method: "GET", url: "/auth/github" });
  const state = new URL(start.headers.location!).searchParams.get("state")!;
  const stateCookie = String(start.headers["set-cookie"]).split(";")[0];
  const callback = await app.inject({
    method: "GET",
    url: `/auth/github/callback?code=code&state=${encodeURIComponent(state)}`,
    headers: { cookie: stateCookie }
  });
  assert.equal(callback.statusCode, 302);
  const cookies = callback.headers["set-cookie"] as string[];
  const sessionCookie = cookies.find((value) => value.startsWith("ftree_session="))!.split(";")[0];
  const me = await app.inject({
    method: "GET",
    url: "/api/v1/me",
    headers: { cookie: sessionCookie }
  });
  assert.equal(me.statusCode, 200);
  assert.equal(me.json().user.id, USER_ID);
  assert.equal(me.json().user.issuer, "https://ftree.local/auth/github");
  await app.close();
});


test("GitHub logout clears the session cookie with secure attributes", async () => {
  const app = Fastify();
  await app.register(registerGitHubOAuthRoutes, {
    config: { ...config, secureCookies: true },
    resolveIdentity: async () => null
  });
  const response = await app.inject({
    method: "POST",
    url: "/auth/logout",
    headers: { cookie: "ftree_session=old-session-token" }
  });
  assert.equal(response.statusCode, 204);
  const header = response.headers["set-cookie"];
  const value = Array.isArray(header) ? header.join("; ") : String(header ?? "");
  assert.match(value, /ftree_session=;/);
  assert.match(value, /Path=\//);
  assert.match(value, /HttpOnly/);
  assert.match(value, /SameSite=Lax/);
  assert.match(value, /Max-Age=0/);
  assert.match(value, /Secure/);
  await app.close();
});

test("GitHub session verifier rejects an expired signed session", async () => {
  const { SignJWT } = await import("jose");
  const now = Math.floor(Date.now() / 1000);
  const token = await new SignJWT({ provider: "github", externalSubject: "1234567" })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuer("https://ftree.local/auth/github")
    .setAudience("ftree-api")
    .setSubject(USER_ID)
    .setIssuedAt(now - 120)
    .setExpirationTime(now - 60)
    .sign(new TextEncoder().encode(config.sessionSecret));
  await assert.rejects(
    createGitHubSessionVerifier(config.sessionSecret)(token),
    /Invalid or expired/
  );
});
