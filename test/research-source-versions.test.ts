import assert from "node:assert/strict";
import test from "node:test";
import type { QueryResult, QueryResultRow } from "pg";
import type { UserTransaction } from "../src/db/tenant.js";
import type { UserTransactionRunner } from "../src/routes/resources.js";
import {
  createResearchSourceVersion,
  type ResearchSourceVersionRecord
} from "../src/domain/research-source-versions.js";
import { InputValidationError } from "../src/domain/errors.js";
import { buildApp } from "../src/app.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const SOURCE_ID = "22222222-2222-4222-8222-222222222222";
const VERSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function createHarness(options: { noSource?: boolean; fail?: boolean; failCode?: string } = {}) {
  const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
  const tx: UserTransaction = {
    userId: USER_ID,
    async query<R extends QueryResultRow = QueryResultRow>(sql: string, values?: readonly unknown[]): Promise<QueryResult<R>> {
      calls.push({ sql, values });
      if (options.failCode) throw Object.assign(new Error("constraint"), { code: options.failCode });
      if (options.fail) throw new Error("database offline");
      if (sql.includes("FOR UPDATE")) {
        return { rows: options.noSource ? [] : [{ id: SOURCE_ID }] as unknown as R[], command: "SELECT", rowCount: options.noSource ? 0 : 1, oid: 0, fields: [] };
      }
      const row: ResearchSourceVersionRecord = {
        id: VERSION_ID,
        source_id: SOURCE_ID,
        version_number: 3,
        title: "Network Architecture Standard",
        publisher: "Example Standards Body",
        source_type: "standard",
        source_url: "https://example.org/standard",
        version_label: "2026 edition",
        published_at: null,
        accessed_at: "2026-12-20T00:00:00.000Z",
        content_hash: "sha256:abc",
        metadata_snapshot: { edition: "2026" },
        captured_at: "2026-12-20T00:00:00.000Z"
      };
      return { rows: [row] as unknown as R[], command: "INSERT", rowCount: 1, oid: 0, fields: [] };
    }
  };
  const runner: UserTransactionRunner = async (_request, work) => work(tx);
  const app = buildApp({
    logger: false,
    authVerifier: async () => ({ id: USER_ID, issuer: "https://issuer.example", audience: "ftree-test" }),
    resourceTransaction: runner
  });
  return { app, calls, tx };
}

test("createResearchSourceVersion locks the owned source then snapshots server-side fields", async () => {
  const { tx, calls } = createHarness();
  const item = await createResearchSourceVersion(tx, { source_id: SOURCE_ID });
  assert.equal(item?.version_number, 3);
  assert.match(calls[0]?.sql ?? "", /FOR UPDATE/);
  assert.match(calls[1]?.sql ?? "", /COALESCE\(\(SELECT MAX\(v\.version_number\)/);
  assert.match(calls[1]?.sql ?? "", /s\.title, s\.publisher, s\.source_type/);
  assert.deepEqual(calls.map((call) => call.values), [[SOURCE_ID, USER_ID], [USER_ID, SOURCE_ID]]);
});

test("createResearchSourceVersion rejects invalid source UUID before SQL", async () => {
  const { tx, calls } = createHarness();
  await assert.rejects(createResearchSourceVersion(tx, { source_id: "bad" }), InputValidationError);
  assert.equal(calls.length, 0);
});

test("createResearchSourceVersion returns null for missing or cross-tenant source", async () => {
  const { tx, calls } = createHarness({ noSource: true });
  assert.equal(await createResearchSourceVersion(tx, { source_id: SOURCE_ID }), null);
  assert.equal(calls.length, 1);
});

test("POST /api/v1/research-source-versions creates an owner-scoped immutable version", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST", url: "/api/v1/research-source-versions",
    headers: { authorization: "Bearer test-token" }, payload: { source_id: SOURCE_ID }
  });
  assert.equal(response.statusCode, 201);
  assert.equal(response.json().item.id, VERSION_ID);
  assert.deepEqual(calls[0]?.values, [SOURCE_ID, USER_ID]);
  assert.deepEqual(calls[1]?.values, [USER_ID, SOURCE_ID]);
  await app.close();
});

test("POST /api/v1/research-source-versions strips caller-supplied snapshot and owner data", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST", url: "/api/v1/research-source-versions",
    headers: { authorization: "Bearer test-token" },
    payload: {
      source_id: SOURCE_ID,
      user_id: "88888888-8888-4888-8888-888888888888",
      version_number: 900,
      title: "Forged title"
    }
  });
  assert.equal(response.statusCode, 201);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0]?.values, [SOURCE_ID, USER_ID]);
  assert.deepEqual(calls[1]?.values, [USER_ID, SOURCE_ID]);
  await app.close();
});

test("POST /api/v1/research-source-versions requires authentication", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST", url: "/api/v1/research-source-versions",
    payload: { source_id: SOURCE_ID }
  });
  assert.equal(response.statusCode, 401);
  assert.equal(calls.length, 0);
  await app.close();
});

test("POST /api/v1/research-source-versions maps missing source, unique conflict and DB failure", async () => {
  const missing = createHarness({ noSource: true });
  const missingResponse = await missing.app.inject({
    method: "POST", url: "/api/v1/research-source-versions",
    headers: { authorization: "Bearer test-token" }, payload: { source_id: SOURCE_ID }
  });
  assert.equal(missingResponse.statusCode, 409);
  await missing.app.close();

  const conflict = createHarness({ failCode: "23505" });
  const conflictResponse = await conflict.app.inject({
    method: "POST", url: "/api/v1/research-source-versions",
    headers: { authorization: "Bearer test-token" }, payload: { source_id: SOURCE_ID }
  });
  assert.equal(conflictResponse.statusCode, 409);
  await conflict.app.close();

  const unavailable = createHarness({ fail: true });
  const unavailableResponse = await unavailable.app.inject({
    method: "POST", url: "/api/v1/research-source-versions",
    headers: { authorization: "Bearer test-token" }, payload: { source_id: SOURCE_ID }
  });
  assert.equal(unavailableResponse.statusCode, 503);
  await unavailable.app.close();
});
