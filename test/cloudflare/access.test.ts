import assert from "node:assert/strict";
import test from "node:test";
import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  SignJWT
} from "jose";
import {
  CloudflareAccessAuthError,
  createCloudflareAccessVerifier
} from "../../src/cloudflare/access.js";

const ISSUER = "https://ftree-test.cloudflareaccess.com";
const AUDIENCE = "ftree-test-audience";

test("verifies a Cloudflare Access application JWT and keeps external IDs explicit", async () => {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  jwk.kid = "access-test-key";
  jwk.alg = "RS256";
  jwk.use = "sig";

  const verifier = createCloudflareAccessVerifier({
    teamDomain: ISSUER,
    audience: AUDIENCE,
    jwks: createLocalJWKSet({ keys: [jwk] })
  });

  const now = Math.floor(Date.now() / 1000);
  const token = await new SignJWT({
    type: "app",
    email: "admin@example.test",
    user_uuid: "cf-user-uuid"
  })
    .setProtectedHeader({ alg: "RS256", kid: "access-test-key" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setSubject("cloudflare-subject")
    .setIssuedAt(now - 1)
    .setExpirationTime(now + 300)
    .sign(privateKey);

  const identity = await verifier(token);
  assert.equal(identity.subject, "cloudflare-subject");
  assert.equal(identity.email, "admin@example.test");
  assert.equal(identity.cloudflareUserUuid, "cf-user-uuid");
  assert.equal("userId" in identity, false);
  assert.equal("internalUserId" in identity, false);
});

test("rejects the wrong audience, issuer, expiry, token type, and empty service-token subject", async () => {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  jwk.kid = "access-test-key";
  jwk.alg = "RS256";
  jwk.use = "sig";
  const verifier = createCloudflareAccessVerifier({
    teamDomain: ISSUER,
    audience: AUDIENCE,
    jwks: createLocalJWKSet({ keys: [jwk] })
  });
  const now = Math.floor(Date.now() / 1000);

  async function sign(options: {
    issuer?: string;
    audience?: string;
    expired?: boolean;
    type?: string;
    subject?: string;
  } = {}) {
    return new SignJWT({ type: options.type ?? "app" })
      .setProtectedHeader({ alg: "RS256", kid: "access-test-key" })
      .setIssuer(options.issuer ?? ISSUER)
      .setAudience(options.audience ?? AUDIENCE)
      .setSubject(options.subject ?? "cloudflare-subject")
      .setIssuedAt(now - 1)
      .setExpirationTime(options.expired ? now - 1 : now + 300)
      .sign(privateKey);
  }

  await assert.rejects(() => sign({ audience: "other-app" }).then(verifier), CloudflareAccessAuthError);
  await assert.rejects(() => sign({ issuer: "https://wrong.cloudflareaccess.com" }).then(verifier), CloudflareAccessAuthError);
  await assert.rejects(() => sign({ expired: true }).then(verifier), CloudflareAccessAuthError);
  await assert.rejects(() => sign({ type: "org" }).then(verifier), CloudflareAccessAuthError);
  await assert.rejects(() => sign({ subject: "" }).then(verifier), CloudflareAccessAuthError);
});

test("requires a valid HTTPS team domain and non-empty audience", () => {
  assert.throws(
    () => createCloudflareAccessVerifier({ teamDomain: "http://ftree.cloudflareaccess.com", audience: AUDIENCE }),
    /HTTPS/
  );
  assert.throws(
    () => createCloudflareAccessVerifier({ teamDomain: ISSUER, audience: " " }),
    /ACCESS_AUDIENCE/
  );
});
