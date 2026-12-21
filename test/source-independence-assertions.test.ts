import assert from "node:assert/strict";
import test from "node:test";
import type { QueryResult, QueryResultRow } from "pg";
import type { UserTransaction } from "../src/db/tenant.js";
import type { UserTransactionRunner } from "../src/routes/resources.js";
import {
  createSourceIndependenceAssertion,
  type CreateSourceIndependenceAssertionInput,
  type SourceIndependenceAssertionRecord
} from "../src/domain/source-independence-assertions.js";
import { InputValidationError } from "../src/domain/errors.js";
import { buildApp } from "../src/app.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const SOURCE_A = "22222222-2222-4222-8222-222222222222";
const SOURCE_B = "33333333-3333-4333-8333-333333333333";
const ASSERTION_ID = "99999999-9999-4999-8999-999999999999";
const payload: CreateSourceIndependenceAssertionInput = {
  source_a_id: SOURCE_B,
  source_b_id: SOURCE_A,
  relationship: "partially_dependent",
  rationale: "Both reports cite a shared upstream source.",
  methodology_version: "independence-v1"
};

function createHarness(options: { fail?: boolean; failCode?: string } = {}) {
  const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
  const tx: UserTransaction = {
    userId: USER_ID,
    async query<R extends QueryResultRow = QueryResultRow>(sql: string, values?: readonly unknown[]): Promise<QueryResult<R>> {
      calls.push({ sql, values });
      if (options.failCode) throw Object.assign(new Error("constraint"), { code: options.failCode });
      if (options.fail) throw new Error("database offline");
      const row: SourceIndependenceAssertionRecord = {
        id: ASSERTION_ID,
        source_a_id: SOURCE_A,
        source_b_id: SOURCE_B,
        relationship: "partially_dependent",
        rationale: "Both reports cite a shared upstream source.",
        methodology_version: "independence-v1",
        created_at: "2026-12-20T00:00:00.000Z"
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

test("createSourceIndependenceAssertion canonicalizes source IDs and derives owner", async () => {
  const { tx, calls } = createHarness();
  const item = await createSourceIndependenceAssertion(tx, payload);
  assert.equal(item.id, ASSERTION_ID);
  assert.match(calls[0]?.sql ?? "", /INSERT INTO public\.source_independence_assertions/);
  assert.deepEqual(calls[0]?.values, [
    USER_ID, SOURCE_A, SOURCE_B, "partially_dependent",
    "Both reports cite a shared upstream source.", "independence-v1"
  ]);
});

test("createSourceIndependenceAssertion rejects invalid and identical source IDs before SQL", async () => {
  const { tx, calls } = createHarness();
  await assert.rejects(createSourceIndependenceAssertion(tx, { ...payload, source_a_id: "bad" }), InputValidationError);
  await assert.rejects(createSourceIndependenceAssertion(tx, { ...payload, source_a_id: SOURCE_A, source_b_id: SOURCE_A }), InputValidationError);
  assert.equal(calls.length, 0);
});

test("createSourceIndependenceAssertion rejects unsupported relationship and blank rationale", async () => {
  const { tx, calls } = createHarness();
  await assert.rejects(createSourceIndependenceAssertion(tx, { ...payload, relationship: "maybe" as never }), InputValidationError);
  await assert.rejects(createSourceIndependenceAssertion(tx, { ...payload, rationale: "short" }), InputValidationError);
  await assert.rejects(createSourceIndependenceAssertion(tx, { ...payload, methodology_version: " " }), InputValidationError);
  assert.equal(calls.length, 0);
});

test("POST /api/v1/source-independence-assertions creates a canonical owner-scoped assertion", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST", url: "/api/v1/source-independence-assertions",
    headers: { authorization: "Bearer test-token" }, payload
  });
  assert.equal(response.statusCode, 201);
  assert.equal(response.json().item.id, ASSERTION_ID);
  assert.equal(calls[0]?.values?.[0], USER_ID);
  assert.deepEqual(calls[0]?.values?.slice(1, 3), [SOURCE_A, SOURCE_B]);
  await app.close();
});

test("POST /api/v1/source-independence-assertions never trusts caller user_id", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST", url: "/api/v1/source-independence-assertions",
    headers: { authorization: "Bearer test-token" },
    payload: { ...payload, user_id: "88888888-8888-4888-8888-888888888888" }
  });
  assert.equal(response.statusCode, 201);
  assert.equal(calls[0]?.values?.[0], USER_ID);
  await app.close();
});

test("POST /api/v1/source-independence-assertions requires authentication", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({ method: "POST", url: "/api/v1/source-independence-assertions", payload });
  assert.equal(response.statusCode, 401);
  assert.equal(calls.length, 0);
  await app.close();
});

test("POST /api/v1/source-independence-assertions maps missing source and DB failure safely", async () => {
  const missing = createHarness({ failCode: "23503" });
  const missingResponse = await missing.app.inject({
    method: "POST", url: "/api/v1/source-independence-assertions",
    headers: { authorization: "Bearer test-token" }, payload
  });
  assert.equal(missingResponse.statusCode, 409);
  await missing.app.close();

  const unavailable = createHarness({ fail: true });
  const unavailableResponse = await unavailable.app.inject({
    method: "POST", url: "/api/v1/source-independence-assertions",
    headers: { authorization: "Bearer test-token" }, payload
  });
  assert.equal(unavailableResponse.statusCode, 503);
  await unavailable.app.close();
});

test("POST /api/v1/source-independence-assertions rejects invalid schema values", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST", url: "/api/v1/source-independence-assertions",
    headers: { authorization: "Bearer test-token" },
    payload: { ...payload, relationship: "unknown-ish" }
  });
  assert.equal(response.statusCode, 400);
  assert.equal(calls.length, 0);
  await app.close();
});
