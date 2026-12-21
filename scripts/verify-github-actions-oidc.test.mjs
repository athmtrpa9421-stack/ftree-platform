import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPairSync, sign as signJwt } from "node:crypto";
import { requestGitHubActionsOidcToken, verifyGitHubActionsToken } from "./verify-github-actions-oidc.mjs";

const ISSUER = "https://token.actions.githubusercontent.com";
const now = 1_800_000_000;
const expected = {
  audience: "ftree-sandbox",
  repository: "athmtrpa9421-stack/ftree-platform",
  repositoryId: "1485448820",
  repositoryOwner: "athmtrpa9421-stack",
  repositoryOwnerId: "351426389",
  ref: "refs/heads/sandbox/github-actions-oidc-20261220",
  workflowRef: "athmtrpa9421-stack/ftree-platform/.github/workflows/ftree-oidc-sandbox.yml@refs/heads/sandbox/github-actions-oidc-20261220",
  eventName: "push",
  runId: "42"
};

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const publicJwk = publicKey.export({ format: "jwk" });

function b64(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function makeToken(overrides = {}, signingKey = privateKey, kid = "ftree-test-key") {
  const header = b64({ alg: "RS256", typ: "JWT", kid });
  const payload = b64({
    iss: ISSUER,
    sub: `repo:${expected.repositoryOwner}@${expected.repositoryOwnerId}/${expected.repository.split("/")[1]}@${expected.repositoryId}:ref:${expected.ref}`,
    aud: expected.audience,
    iat: now - 30,
    exp: now + 300,
    repository: expected.repository,
    repository_id: expected.repositoryId,
    repository_owner: expected.repositoryOwner,
    repository_owner_id: expected.repositoryOwnerId,
    ref: expected.ref,
    workflow_ref: expected.workflowRef,
    event_name: expected.eventName,
    run_id: expected.runId,
    ...overrides
  });
  const input = Buffer.from(`${header}.${payload}`);
  const signature = signJwt("RSA-SHA256", input, signingKey).toString("base64url");
  return `${header}.${payload}.${signature}`;
}

function mockFetch(jwk = { ...publicJwk, kid: "ftree-test-key", use: "sig", alg: "RS256" }) {
  return async (input) => {
    const url = String(input);
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return new Response(JSON.stringify({
        issuer: ISSUER,
        jwks_uri: `${ISSUER}/.well-known/jwks`
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url === `${ISSUER}/.well-known/jwks`) {
      return new Response(JSON.stringify({ keys: [jwk] }), {
        status: 200, headers: { "content-type": "application/json" }
      });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };
}

test("accepts a signed token bound to this repository, owner, sandbox branch and workflow", async () => {
  const result = await verifyGitHubActionsToken(makeToken(), expected, mockFetch(), now);
  assert.equal(result.status, "PASS");
  assert.equal(result.repositoryId, expected.repositoryId);
  assert.equal(result.ref, expected.ref);
  assert.equal(result.runId, expected.runId);
});

test("rejects a forged JWT signature", async () => {
  const token = makeToken();
  const parts = token.split(".");
  parts[2] = Buffer.alloc(256, 1).toString("base64url");
  await assert.rejects(
    verifyGitHubActionsToken(parts.join("."), expected, mockFetch(), now),
    /signature verification failed/
  );
});

test("rejects repository, owner, workflow, branch, event and audience mismatches", async () => {
  const cases = [
    [{ repository_id: "other" }, /claim mismatch: repository_id/],
    [{ repository_owner_id: "other" }, /claim mismatch: repository_owner_id/],
    [{ workflow_ref: "attacker/workflow.yml" }, /claim mismatch: workflow_ref/],
    [{ ref: "refs/heads/main" }, /claim mismatch: ref/],
    [{ event_name: "pull_request" }, /claim mismatch: event_name/],
    [{ aud: "other-audience" }, /issuer or audience/],
    [{ sub: `repo:${expected.repository}:ref:${expected.ref}` }, /claim mismatch: sub/]
  ];
  for (const [overrides, pattern] of cases) {
    await assert.rejects(
      verifyGitHubActionsToken(makeToken(overrides), expected, mockFetch(), now),
      pattern
    );
  }
});

test("rejects trust policies that are not sandbox branch push policies", async () => {
  await assert.rejects(
    verifyGitHubActionsToken(makeToken(), { ...expected, ref: "refs/heads/main" }, mockFetch(), now),
    /sandbox branch push/
  );
  await assert.rejects(
    verifyGitHubActionsToken(makeToken(), { ...expected, eventName: "workflow_dispatch" }, mockFetch(), now),
    /sandbox branch push/
  );
});

test("rejects expired tokens and tokens issued in the future", async () => {
  await assert.rejects(
    verifyGitHubActionsToken(makeToken({ exp: now - 120 }), expected, mockFetch(), now),
    /validity window/
  );
  await assert.rejects(
    verifyGitHubActionsToken(makeToken({ iat: now + 120 }), expected, mockFetch(), now),
    /validity window/
  );
});

test("rejects a signing key that does not match the JWT key identifier", async () => {
  await assert.rejects(
    verifyGitHubActionsToken(makeToken(), expected, mockFetch({ ...publicJwk, kid: "another-key", use: "sig" }), now),
    /No trusted GitHub RSA signing key/
  );
});


test("requests an OIDC token from the GitHub runner token endpoint without exposing it", async () => {
  const expectedToken = makeToken();
  const env = {
    ACTIONS_ID_TOKEN_REQUEST_URL: "https://vstoken.actions.githubusercontent.com/_apis/oidc/token?api-version=2.0",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "runner-request-token",
    FTREE_OIDC_AUDIENCE: "ftree-sandbox"
  };
  let observedUrl;
  const token = await requestGitHubActionsOidcToken(env, async (input, init) => {
    observedUrl = new URL(String(input));
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer runner-request-token");
    return new Response(JSON.stringify({ value: expectedToken }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  });
  assert.equal(token, expectedToken);
  assert.equal(observedUrl.hostname, "vstoken.actions.githubusercontent.com");
  assert.equal(observedUrl.searchParams.get("audience"), "ftree-sandbox");
});

test("rejects an untrusted Actions token request host before sending the runner credential", async () => {
  let fetchCalled = false;
  await assert.rejects(
    requestGitHubActionsOidcToken({
      ACTIONS_ID_TOKEN_REQUEST_URL: "https://attacker.example/token",
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "runner-request-token"
    }, async () => { fetchCalled = true; throw new Error("must not fetch"); }),
    /trusted GitHub Actions HTTPS origin/
  );
  assert.equal(fetchCalled, false);
});

test("accepts GitHub-owned Actions runner token endpoint subdomains", async () => {
  for (const hostname of [
    "vstoken.actions.githubusercontent.com",
    "pipelines.actions.githubusercontent.com",
    "tokenghub.actions.githubusercontent.com"
  ]) {
    const token = await requestGitHubActionsOidcToken({
      ACTIONS_ID_TOKEN_REQUEST_URL: "https://" + hostname + "/_apis/oidc/token?api-version=2.0",
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "runner-request-token"
    }, async () => new Response(JSON.stringify({ value: makeToken() }), {
      status: 200, headers: { "content-type": "application/json" }
    }));
    assert.ok(token.length > 100);
  }
});

test("rejects non-GitHub domains, nested lookalikes, credentials and non-HTTPS runner endpoints", async () => {
  const badUrls = [
    "https://attacker.example/token",
    "https://vstoken.actions.githubusercontent.com.attacker.example/token",
    "https://nested.vstoken.actions.githubusercontent.com/token",
    "http://vstoken.actions.githubusercontent.com/token",
    "https://user@vstoken.actions.githubusercontent.com/token",
    "https://vstoken.actions.githubusercontent.com:8443/token"
  ];
  for (const url of badUrls) {
    let fetchCalled = false;
    await assert.rejects(
      requestGitHubActionsOidcToken({
        ACTIONS_ID_TOKEN_REQUEST_URL: url,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "runner-request-token"
      }, async () => { fetchCalled = true; throw new Error("must not fetch"); }),
      /trusted GitHub Actions HTTPS origin/
    );
    assert.equal(fetchCalled, false);
  }
});
