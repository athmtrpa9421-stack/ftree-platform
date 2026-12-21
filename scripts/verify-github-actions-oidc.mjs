import { createPublicKey, verify as verifySignature } from "node:crypto";
import { pathToFileURL } from "node:url";

const ISSUER = "https://token.actions.githubusercontent.com";
const DISCOVERY_URL = new URL("/.well-known/openid-configuration", ISSUER);
const EXPECTED_JWKS_HOST = "token.actions.githubusercontent.com";
const WORKFLOW_PATH = "/.github/workflows/ftree-oidc-sandbox.yml";
const CLOCK_SKEW_SECONDS = 60;

function requireString(value, name) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`Missing required GitHub Actions value: ${name}`);
  }
  return value.trim();
}

function decodeJsonSegment(segment, name) {
  try {
    return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  } catch {
    throw new Error(`GitHub OIDC token has an invalid ${name} segment`);
  }
}

function immutableRepositorySubject(expected) {
  const parts = expected.repository.split("/");
  if (parts.length !== 2 || parts[0] !== expected.repositoryOwner ||
      !expected.repositoryId || !expected.repositoryOwnerId) {
    throw new Error("GitHub OIDC trust policy is missing immutable repository identity fields");
  }
  return `repo:${parts[0]}@${expected.repositoryOwnerId}/${parts[1]}@${expected.repositoryId}:ref:${expected.ref}`;
}

function expectedFromEnvironment(env) {
  const expected = {
    audience: requireString(env.FTREE_OIDC_AUDIENCE || "ftree-sandbox", "FTREE_OIDC_AUDIENCE"),
    repository: requireString(env.GITHUB_REPOSITORY, "GITHUB_REPOSITORY"),
    repositoryId: requireString(env.GITHUB_REPOSITORY_ID, "GITHUB_REPOSITORY_ID"),
    repositoryOwner: requireString(env.GITHUB_REPOSITORY_OWNER, "GITHUB_REPOSITORY_OWNER"),
    repositoryOwnerId: requireString(env.GITHUB_REPOSITORY_OWNER_ID, "GITHUB_REPOSITORY_OWNER_ID"),
    ref: requireString(env.GITHUB_REF, "GITHUB_REF"),
    workflowRef: requireString(env.GITHUB_WORKFLOW_REF, "GITHUB_WORKFLOW_REF"),
    eventName: requireString(env.GITHUB_EVENT_NAME, "GITHUB_EVENT_NAME"),
    runId: requireString(env.GITHUB_RUN_ID, "GITHUB_RUN_ID")
  };
  if (!expected.ref.startsWith("refs/heads/sandbox/")) {
    throw new Error("Refusing OIDC verification outside refs/heads/sandbox/*");
  }
  if (expected.eventName !== "push") {
    throw new Error("This sandbox verifier accepts push events only");
  }
  const expectedWorkflowRef = `${expected.repository}${WORKFLOW_PATH}@${expected.ref}`;
  if (expected.workflowRef !== expectedWorkflowRef) {
    throw new Error("The selected workflow is not the FTREE sandbox OIDC workflow on this branch");
  }
  return expected;
}

export async function requestGitHubActionsOidcToken(env = process.env, fetchImpl = fetch) {
  const requestUrl = new URL(requireString(env.ACTIONS_ID_TOKEN_REQUEST_URL, "ACTIONS_ID_TOKEN_REQUEST_URL"));
  const requestToken = requireString(env.ACTIONS_ID_TOKEN_REQUEST_TOKEN, "ACTIONS_ID_TOKEN_REQUEST_TOKEN");
  const trustedRunnerHost = /^[a-z0-9-]+\.actions\.githubusercontent\.com$/i.test(requestUrl.hostname);
  if (requestUrl.protocol !== "https:" || !trustedRunnerHost ||
      requestUrl.username || requestUrl.password || requestUrl.port) {
    throw new Error("GitHub Actions OIDC request endpoint is not a trusted GitHub Actions HTTPS origin");
  }
  requestUrl.searchParams.set("audience", env.FTREE_OIDC_AUDIENCE || "ftree-sandbox");
  const response = await fetchImpl(requestUrl, {
    headers: { accept: "application/json", authorization: `Bearer ${requestToken}` },
    method: "GET",
    redirect: "error"
  });
  if (!response.ok) throw new Error(`GitHub Actions OIDC token request failed (HTTP ${response.status})`);
  const body = await response.json();
  if (!body || typeof body.value !== "string" || body.value.length < 100 || body.value.length > 16384) {
    throw new Error("GitHub Actions returned an invalid OIDC token response");
  }
  return body.value;
}

export async function verifyGitHubActionsToken(token, expected, fetchImpl = fetch, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (typeof token !== "string" || token.length < 100 || token.length > 16384) {
    throw new Error("GitHub OIDC token is missing or outside the accepted size limit");
  }
  if (!expected || !expected.ref?.startsWith("refs/heads/sandbox/") || expected.eventName !== "push") {
    throw new Error("Expected trust policy must restrict verification to sandbox branch push events");
  }

  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => !part)) throw new Error("GitHub OIDC token is not a compact JWT");
  const header = decodeJsonSegment(parts[0], "header");
  const claims = decodeJsonSegment(parts[1], "payload");
  if (header.alg !== "RS256" || typeof header.kid !== "string" || header.kid.length === 0 ||
      header.jku !== undefined || header.x5u !== undefined || header.crit !== undefined) {
    throw new Error("GitHub OIDC token header is not an accepted RS256 header");
  }

  const discoveryResponse = await fetchImpl(DISCOVERY_URL, { headers: { accept: "application/json" }, redirect: "error" });
  if (!discoveryResponse.ok) throw new Error(`GitHub OIDC discovery failed (HTTP ${discoveryResponse.status})`);
  const discovery = await discoveryResponse.json();
  if (discovery.issuer !== ISSUER || typeof discovery.jwks_uri !== "string") {
    throw new Error("GitHub OIDC discovery metadata does not match the trusted issuer");
  }

  const jwksUrl = new URL(discovery.jwks_uri);
  if (jwksUrl.protocol !== "https:" || jwksUrl.hostname !== EXPECTED_JWKS_HOST ||
      jwksUrl.username || jwksUrl.password || jwksUrl.port) {
    throw new Error("GitHub OIDC signing keys are not served by the expected HTTPS origin");
  }
  const keysResponse = await fetchImpl(jwksUrl, { headers: { accept: "application/json" }, redirect: "error" });
  if (!keysResponse.ok) throw new Error(`GitHub OIDC signing-key request failed (HTTP ${keysResponse.status})`);
  const jwks = await keysResponse.json();
  if (!Array.isArray(jwks.keys)) throw new Error("GitHub OIDC signing-key response is invalid");
  const signingKey = jwks.keys.find((key) =>
    key && key.kty === "RSA" && key.use === "sig" && key.kid === header.kid &&
    (key.alg === undefined || key.alg === "RS256") && typeof key.n === "string" && typeof key.e === "string"
  );
  if (!signingKey) throw new Error("No trusted GitHub RSA signing key matches the token key ID");

  let publicKey;
  try {
    publicKey = createPublicKey({ key: signingKey, format: "jwk" });
  } catch {
    throw new Error("GitHub OIDC signing key could not be imported");
  }
  const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, "utf8");
  const signature = Buffer.from(parts[2], "base64url");
  if (!verifySignature("RSA-SHA256", signingInput, publicKey, signature)) {
    throw new Error("GitHub OIDC token signature verification failed");
  }

  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== ISSUER || !audience.includes(expected.audience)) {
    throw new Error("GitHub OIDC issuer or audience does not match the sandbox trust policy");
  }
  const exactClaims = [
    ["repository", expected.repository],
    ["repository_id", expected.repositoryId],
    ["repository_owner", expected.repositoryOwner],
    ["repository_owner_id", expected.repositoryOwnerId],
    ["ref", expected.ref],
    ["workflow_ref", expected.workflowRef],
    ["event_name", expected.eventName],
    ["run_id", expected.runId],
    ["sub", immutableRepositorySubject(expected)]
  ];
  for (const [claimName, expectedValue] of exactClaims) {
    if (String(claims[claimName] ?? "") !== expectedValue) {
      throw new Error(`GitHub OIDC claim mismatch: ${claimName}`);
    }
  }

  if (!Number.isFinite(claims.iat) || !Number.isFinite(claims.exp) ||
      claims.exp <= nowSeconds - CLOCK_SKEW_SECONDS ||
      claims.iat > nowSeconds + CLOCK_SKEW_SECONDS ||
      claims.exp <= claims.iat ||
      (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > nowSeconds + CLOCK_SKEW_SECONDS))) {
    throw new Error("GitHub OIDC token is outside its accepted validity window");
  }

  return {
    status: "PASS",
    issuer: claims.iss,
    audience: expected.audience,
    repository: claims.repository,
    repositoryId: claims.repository_id,
    repositoryOwnerId: claims.repository_owner_id,
    workflowRef: claims.workflow_ref,
    ref: claims.ref,
    eventName: claims.event_name,
    runId: String(claims.run_id)
  };
}

export async function runFromGitHubActions(env = process.env, fetchImpl = fetch) {
  const expected = expectedFromEnvironment(env);
  const token = await requestGitHubActionsOidcToken(env, fetchImpl);
  const result = await verifyGitHubActionsToken(token, expected, fetchImpl);
  console.log(JSON.stringify(result, null, 2));
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runFromGitHubActions().catch((error) => {
    console.error(`FTREE GitHub Actions OIDC verification failed: ${error.message}`);
    process.exitCode = 1;
  });
}
