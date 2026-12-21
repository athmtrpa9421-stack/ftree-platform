const issuer = "https://token.actions.githubusercontent.com";
const configurationUrl = new URL(".well-known/openid-configuration", issuer.endsWith("/") ? issuer : issuer + "/");

const response = await fetch(configurationUrl, { headers: { accept: "application/json" } });
if (!response.ok) throw new Error(`GitHub OIDC discovery returned HTTP ${response.status}`);
const configuration = await response.json() as { issuer?: string; jwks_uri?: string; claims_supported?: string[] };

if (configuration.issuer !== issuer) throw new Error("GitHub OIDC discovery issuer mismatch");
if (typeof configuration.jwks_uri !== "string") throw new Error("GitHub OIDC discovery has no JWKS URI");
const jwksUrl = new URL(configuration.jwks_uri);
if (jwksUrl.protocol !== "https:" || jwksUrl.hostname !== "token.actions.githubusercontent.com") {
  throw new Error("GitHub OIDC JWKS endpoint is not the expected HTTPS origin");
}
const keysResponse = await fetch(jwksUrl, { headers: { accept: "application/json" } });
if (!keysResponse.ok) throw new Error(`GitHub OIDC JWKS returned HTTP ${keysResponse.status}`);
const jwks = await keysResponse.json() as { keys?: Array<{ kid?: string; kty?: string; use?: string }> };
if (!Array.isArray(jwks.keys) || jwks.keys.length === 0) throw new Error("GitHub OIDC JWKS contains no signing keys");
if (!jwks.keys.some((key) => key.kty === "RSA" && key.use === "sig" && typeof key.kid === "string")) {
  throw new Error("GitHub OIDC JWKS has no usable RSA signing key");
}
console.log(JSON.stringify({
  status: "PASS",
  issuer: configuration.issuer,
  jwksHost: jwksUrl.host,
  signingKeyCount: jwks.keys.length,
  claimsSupported: (configuration.claims_supported ?? []).filter((claim) =>
    ["iss", "aud", "sub", "repository_id", "repository_owner_id", "workflow_ref", "ref", "event_name", "run_id"].includes(claim)
  )
}, null, 2));
