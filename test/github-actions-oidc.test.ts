import assert from "node:assert/strict";
import test from "node:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import {
  createGitHubActionsTokenVerifier,
  GITHUB_ACTIONS_ISSUER,
  type GitHubActionsTrustPolicy
} from "../src/auth/github-actions-oidc.js";

const policy: GitHubActionsTrustPolicy = {
  audience: "ftree-sandbox",
  repositoryId: "123456789",
  repositoryOwnerId: "9876543",
  workflowRef: "athmtrpa9421-stack/ftree-platform/.github/workflows/ftree-oidc-sandbox.yml@refs/heads/main",
  ref: "refs/heads/main",
  allowedEventNames: ["workflow_dispatch"]
};

async function signedToken(overrides: Record<string, unknown> = {}) {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  jwk.kid = "ftree-test-key";
  const token = await new SignJWT({
    repository_id: policy.repositoryId,
    repository_owner_id: policy.repositoryOwnerId,
    workflow_ref: policy.workflowRef,
    ref: policy.ref,
    event_name: "workflow_dispatch",
    run_id: "77",
    ...overrides
  })
    .setProtectedHeader({ alg: "RS256", kid: "ftree-test-key" })
    .setIssuer(GITHUB_ACTIONS_ISSUER)
    .setAudience(policy.audience)
    .setSubject("repo:athmtrpa9421-stack/ftree-platform:ref:refs/heads/main")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);
  return { token, keySet: createLocalJWKSet({ keys: [jwk] }) };
}

test("verifies a GitHub Actions token and binds it to the exact repository, owner, workflow and ref", async () => {
  const { token, keySet } = await signedToken();
  const identity = await createGitHubActionsTokenVerifier(policy, keySet)(token);
  assert.equal(identity.repositoryId, policy.repositoryId);
  assert.equal(identity.repositoryOwnerId, policy.repositoryOwnerId);
  assert.equal(identity.workflowRef, policy.workflowRef);
  assert.equal(identity.ref, policy.ref);
  assert.equal(identity.eventName, "workflow_dispatch");
  assert.equal(identity.runId, "77");
});

test("rejects a token from another repository even when its signature and issuer are valid", async () => {
  const { token, keySet } = await signedToken({ repository_id: "999999999" });
  await assert.rejects(createGitHubActionsTokenVerifier(policy, keySet)(token), /outside the trust policy/);
});

test("rejects a token from another workflow or branch", async () => {
  for (const claims of [
    { workflow_ref: "attacker/repo/.github/workflows/other.yml@refs/heads/main" },
    { ref: "refs/heads/untrusted" },
    { event_name: "pull_request" }
  ]) {
    const { token, keySet } = await signedToken(claims);
    await assert.rejects(createGitHubActionsTokenVerifier(policy, keySet)(token), /outside the trust policy/);
  }
});

test("rejects invalid signatures", async () => {
  const first = await signedToken();
  const second = await signedToken();
  await assert.rejects(createGitHubActionsTokenVerifier(policy, first.keySet)(second.token), /outside the trust policy/);
});

test("refuses an incomplete trust policy", () => {
  assert.throws(
    () => createGitHubActionsTokenVerifier({ ...policy, workflowRef: "" }),
    /fully specified/
  );
});
