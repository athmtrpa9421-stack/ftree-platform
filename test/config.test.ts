import test from "node:test";
import assert from "node:assert/strict";
import {
  validateProductionConfiguration,
  type ProductionConfiguration
} from "../src/config/env.js";

const valid: ProductionConfiguration = {
  databaseUrl: "postgresql://ftree_app_login:local-test@db.example.test/ftree",
  databaseSsl: true,
  authJwksUrl: "https://identity.example.test/.well-known/jwks.json",
  authIssuer: "https://identity.example.test/",
  authAudience: "ftree-api"
};

test("production configuration accepts complete HTTPS identity and TLS database settings", () => {
  assert.doesNotThrow(() => validateProductionConfiguration(valid));
});

test("production configuration requires a database URL", () => {
  assert.throws(
    () => validateProductionConfiguration({ ...valid, databaseUrl: undefined }),
    /DATABASE_URL is required/
  );
});

test("production configuration requires database TLS", () => {
  assert.throws(
    () => validateProductionConfiguration({ ...valid, databaseSsl: false }),
    /DATABASE_SSL=true is required/
  );
});

test("production configuration requires all trusted OIDC settings", () => {
  assert.throws(
    () => validateProductionConfiguration({ ...valid, authAudience: "" }),
    /AUTH_JWKS_URL, AUTH_ISSUER, and AUTH_AUDIENCE are required/
  );
});

test("production configuration rejects an HTTP JWKS endpoint", () => {
  assert.throws(
    () => validateProductionConfiguration({
      ...valid,
      authJwksUrl: "http://identity.example.test/jwks"
    }),
    /must use HTTPS/
  );
});

test("production configuration rejects an HTTP issuer", () => {
  assert.throws(
    () => validateProductionConfiguration({
      ...valid,
      authIssuer: "http://identity.example.test/"
    }),
    /must use HTTPS/
  );
});

test("production configuration rejects embedded credentials in identity URLs", () => {
  assert.throws(
    () => validateProductionConfiguration({
      ...valid,
      authJwksUrl: "https://user:password@identity.example.test/jwks"
    }),
    /without embedded credentials/
  );
});
