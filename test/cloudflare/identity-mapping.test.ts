import assert from "node:assert/strict";
import test from "node:test";
import type { QueryResult, QueryResultRow } from "pg";
import type { TransactionClient, TransactionPool } from "../../src/db/tenant.js";
import { resolveFtreeUserId } from "../../src/cloudflare/identity-mapping.js";

const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const identity = {
  provider: "cloudflare_access" as const,
  issuer: "https://team.example.cloudflareaccess.com",
  subject: "external-subject-123"
};

function fakePool(
  userId: string | null,
  options: { failQuery?: boolean; failRelease?: boolean } = {},
  observed?: { sql?: string; values?: unknown[]; released?: number }
): TransactionPool {
  return {
    async connect(): Promise<TransactionClient> {
      return {
        async query<R extends QueryResultRow = QueryResultRow>(
          sql: string,
          values?: unknown[]
        ): Promise<QueryResult<R>> {
          if (observed) {
            observed.sql = sql;
            observed.values = values;
          }
          if (options.failQuery) throw new Error("mapping lookup unavailable");
          return {
            rows: [{ user_id: userId }] as unknown as R[],
            command: "SELECT",
            rowCount: 1,
            oid: 0,
            fields: []
          };
        },
        async release(): Promise<void> {
          if (observed) observed.released = (observed.released ?? 0) + 1;
          if (options.failRelease) throw new Error("release failed");
        }
      };
    }
  };
}

test("resolves only the explicit provider, issuer and subject tuple", async () => {
  const observed: { sql?: string; values?: unknown[]; released?: number } = {};
  const result = await resolveFtreeUserId(fakePool(USER_ID, {}, observed), identity);
  assert.equal(result, USER_ID);
  assert.match(observed.sql ?? "", /ftree_private\.resolve_external_identity/);
  assert.deepEqual(observed.values, [
    "cloudflare_access",
    "https://team.example.cloudflareaccess.com",
    "external-subject-123"
  ]);
  assert.equal(observed.released, 1);
});

test("returns null when no administrator-approved mapping exists", async () => {
  assert.equal(await resolveFtreeUserId(fakePool(null), identity), null);
});

test("rejects invalid issuer and subject before acquiring a connection", async () => {
  let connected = false;
  const pool: TransactionPool = {
    async connect() {
      connected = true;
      throw new Error("must not connect");
    }
  };
  await assert.rejects(
    resolveFtreeUserId(pool, { ...identity, issuer: "http://team.example" }),
    /issuer or subject is invalid/
  );
  await assert.rejects(
    resolveFtreeUserId(pool, { ...identity, subject: "  " }),
    /issuer or subject is invalid/
  );
  assert.equal(connected, false);
});

test("rejects a non-UUID mapping result and still releases the client", async () => {
  const observed: { released?: number } = {};
  await assert.rejects(
    resolveFtreeUserId(fakePool("not-a-uuid", {}, observed), identity),
    /invalid FTREE user UUID/
  );
  assert.equal(observed.released, 1);
});

test("propagates lookup errors and always releases the client", async () => {
  const observed: { released?: number } = {};
  await assert.rejects(
    resolveFtreeUserId(fakePool(null, { failQuery: true }, observed), identity),
    /mapping lookup unavailable/
  );
  assert.equal(observed.released, 1);
});

test("SQL review template uses a restricted SECURITY DEFINER owner and narrow grants", async () => {
  const { readFile } = await import("node:fs/promises");
  const sql = await readFile(
    new URL("../../sql/cloudflare-identity-mapping.template.sql", import.meta.url),
    "utf8"
  );
  assert.match(sql, /CREATE SCHEMA IF NOT EXISTS ftree_private/);
  assert.match(sql, /CREATE TABLE ftree_private\.external_identities/);
  assert.match(sql, /UNIQUE \(provider, issuer, subject\)/);
  assert.match(sql, /REFERENCES auth\.users\(id\)/);
  assert.match(sql, /SECURITY DEFINER/);
  assert.match(sql, /SET search_path = ''/);
  assert.match(sql, /ALTER TABLE ftree_private\.external_identities ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /CREATE POLICY external_identities_lookup_only/);
  assert.match(sql, /REVOKE ALL ON TABLE ftree_private\.external_identities FROM PUBLIC/);
  assert.match(sql, /REVOKE ALL ON TABLE ftree_private\.external_identities FROM service_role/);
  assert.match(sql, /REVOKE ALL ON TABLE ftree_private\.external_identities FROM ftree_app_login/);
  assert.match(sql, /CREATE ROLE ftree_identity_lookup_owner[\s\S]*NOLOGIN[\s\S]*NOINHERIT[\s\S]*NOSUPERUSER[\s\S]*NOBYPASSRLS/);
  assert.match(sql, /existing_role\.rolbypassrls/);
  assert.doesNotMatch(sql, /ALTER ROLE ftree_identity_lookup_owner/);
  assert.match(sql, /ALTER FUNCTION ftree_private\.resolve_external_identity\(text, text, text\)[\s\S]*OWNER TO ftree_identity_lookup_owner/);
  assert.match(sql, /GRANT ftree_identity_lookup_owner TO postgres WITH INHERIT FALSE, SET TRUE/);
  assert.match(sql, /REVOKE ftree_identity_lookup_owner FROM postgres/);
  assert.match(sql, /REVOKE CREATE ON SCHEMA ftree_private FROM ftree_identity_lookup_owner/);
  assert.match(sql, /SET ROLE ftree_identity_lookup_owner/);
  assert.match(sql, /RESET ROLE/);
  assert.match(sql, /REVOKE ALL ON FUNCTION ftree_private\.resolve_external_identity\(text, text, text\) FROM PUBLIC/);
  assert.match(sql, /REVOKE ALL ON FUNCTION ftree_private\.resolve_external_identity\(text, text, text\) FROM service_role/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION ftree_private\.resolve_external_identity/);
  assert.doesNotMatch(sql, /INSERT\s+INTO/i);
  assert.doesNotMatch(sql, /email\s*=/i);
});


test("resolves GitHub identities using the immutable numeric GitHub account ID", async () => {
  const observed: { values?: unknown[] } = {};
  const result = await resolveFtreeUserId(fakePool(USER_ID, {}, observed), {
    provider: "github",
    issuer: "https://github.com",
    subject: "1234567"
  });
  assert.equal(result, USER_ID);
  assert.deepEqual(observed.values, ["github", "https://github.com", "1234567"]);
});
