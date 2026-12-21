import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { AuthenticationError, createJwtVerifier } from "../src/auth/jwt.js";

const ISSUER = "http://localhost/ftree-test-issuer";
const AUDIENCE = "ftree-api";
const USER_ID = "11111111-1111-4111-8111-111111111111";

test("verifies JWT signature, issuer, audience, expiry, and UUID subject using JWKS", async () => {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  jwk.kid = "ftree-test-key";
  jwk.alg = "RS256";
  jwk.use = "sig";

  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json", "cache-control": "public, max-age=60" });
    response.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  try {
    const verifier = createJwtVerifier({
      jwksUrl: `http://localhost:${address.port}/.well-known/jwks.json`,
      issuer: ISSUER,
      audience: AUDIENCE
    });
    const sign = (claims: { sub: string; aud?: string; iss?: string; expired?: boolean }) => {
      const now = Math.floor(Date.now() / 1000);
      return new SignJWT({})
        .setProtectedHeader({ alg: "RS256", kid: "ftree-test-key" })
        .setIssuer(claims.iss ?? ISSUER)
        .setAudience(claims.aud ?? AUDIENCE)
        .setSubject(claims.sub)
        .setIssuedAt(now - 1)
        .setExpirationTime(claims.expired ? now - 1 : now + 300)
        .sign(privateKey);
    };

    const validToken = await sign({ sub: USER_ID });
    const verified = await verifier(validToken);
    assert.equal(verified.id, USER_ID);
    assert.equal(verified.issuer, ISSUER);
    assert.equal(verified.audience, AUDIENCE);

    await assert.rejects(() => sign({ sub: USER_ID, aud: "other-api" }).then(verifier), AuthenticationError);
    await assert.rejects(() => sign({ sub: USER_ID, iss: "https://wrong-issuer.example/" }).then(verifier), AuthenticationError);
    await assert.rejects(() => sign({ sub: USER_ID, expired: true }).then(verifier), AuthenticationError);
    await assert.rejects(() => sign({ sub: "not-a-uuid" }).then(verifier), AuthenticationError);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
