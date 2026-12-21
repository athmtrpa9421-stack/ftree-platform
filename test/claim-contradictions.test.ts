import assert from "node:assert/strict";
import test from "node:test";
import type { QueryResult, QueryResultRow } from "pg";
import type { UserTransaction } from "../src/db/tenant.js";
import type { UserTransactionRunner } from "../src/routes/resources.js";
import {
  createClaimContradiction,
  type ClaimContradictionRecord,
  type CreateClaimContradictionInput
} from "../src/domain/claim-contradictions.js";
import { InputValidationError } from "../src/domain/errors.js";
import { buildApp } from "../src/app.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const CLAIM_A = "22222222-2222-4222-8222-222222222222";
const CLAIM_B = "33333333-3333-4333-8333-333333333333";
const CONTRADICTION_ID = "99999999-9999-4999-8999-999999999999";
const payload: CreateClaimContradictionInput = {
  claim_a_id: CLAIM_B,
  claim_b_id: CLAIM_A,
  contradiction_type: "temporal",
  severity: 0.75,
  description: "The claims describe incompatible timelines."
};

function createHarness(options: { fail?: boolean; failCode?: string } = {}) {
  const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
  const tx: UserTransaction = {
    userId: USER_ID,
    async query<R extends QueryResultRow = QueryResultRow>(sql: string, values?: readonly unknown[]): Promise<QueryResult<R>> {
      calls.push({ sql, values });
      if (options.failCode) throw Object.assign(new Error("constraint"), { code: options.failCode });
      if (options.fail) throw new Error("database offline");
      const row: ClaimContradictionRecord = {
        id: CONTRADICTION_ID,
        claim_a_id: CLAIM_A,
        claim_b_id: CLAIM_B,
        contradiction_type: "temporal",
        severity: "0.75",
        description: "The claims describe incompatible timelines.",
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

test("createClaimContradiction canonicalizes claim order and derives owner", async () => {
  const { tx, calls } = createHarness();
  const item = await createClaimContradiction(tx, payload);
  assert.equal(item.id, CONTRADICTION_ID);
  assert.match(calls[0]?.sql ?? "", /INSERT INTO public\.claim_contradictions/);
  assert.deepEqual(calls[0]?.values, [
    USER_ID, CLAIM_A, CLAIM_B, "temporal", 0.75,
    "The claims describe incompatible timelines."
  ]);
});

test("createClaimContradiction rejects invalid or identical UUIDs before SQL", async () => {
  const { tx, calls } = createHarness();
  await assert.rejects(createClaimContradiction(tx, { ...payload, claim_a_id: "bad" }), InputValidationError);
  await assert.rejects(createClaimContradiction(tx, { ...payload, claim_a_id: CLAIM_A, claim_b_id: CLAIM_A }), InputValidationError);
  assert.equal(calls.length, 0);
});

test("createClaimContradiction rejects invalid type, severity and description", async () => {
  const { tx, calls } = createHarness();
  await assert.rejects(createClaimContradiction(tx, { ...payload, contradiction_type: "unsupported" as never }), InputValidationError);
  await assert.rejects(createClaimContradiction(tx, { ...payload, severity: -0.1 }), InputValidationError);
  await assert.rejects(createClaimContradiction(tx, { ...payload, severity: 1.1 }), InputValidationError);
  await assert.rejects(createClaimContradiction(tx, { ...payload, severity: Number.NaN }), InputValidationError);
  await assert.rejects(createClaimContradiction(tx, { ...payload, description: "short" }), InputValidationError);
  assert.equal(calls.length, 0);
});

test("POST /api/v1/claim-contradictions creates a canonical owner-scoped contradiction", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST", url: "/api/v1/claim-contradictions",
    headers: { authorization: "Bearer test-token" }, payload
  });
  assert.equal(response.statusCode, 201);
  assert.equal(response.json().item.id, CONTRADICTION_ID);
  assert.equal(calls[0]?.values?.[0], USER_ID);
  assert.deepEqual(calls[0]?.values?.slice(1, 3), [CLAIM_A, CLAIM_B]);
  await app.close();
});

test("POST /api/v1/claim-contradictions never trusts caller user_id", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST", url: "/api/v1/claim-contradictions",
    headers: { authorization: "Bearer test-token" },
    payload: { ...payload, user_id: "88888888-8888-4888-8888-888888888888" }
  });
  assert.equal(response.statusCode, 201);
  assert.equal(calls[0]?.values?.[0], USER_ID);
  await app.close();
});

test("POST /api/v1/claim-contradictions requires authentication", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST", url: "/api/v1/claim-contradictions", payload
  });
  assert.equal(response.statusCode, 401);
  assert.equal(calls.length, 0);
  await app.close();
});

test("POST /api/v1/claim-contradictions maps missing or cross-tenant claims to 409", async () => {
  const { app } = createHarness({ failCode: "23503" });
  const response = await app.inject({
    method: "POST", url: "/api/v1/claim-contradictions",
    headers: { authorization: "Bearer test-token" }, payload
  });
  assert.equal(response.statusCode, 409);
  assert.deepEqual(response.json(), { error: "claim_not_found" });
  await app.close();
});

test("POST /api/v1/claim-contradictions fails closed when database is unavailable", async () => {
  const { app } = createHarness({ fail: true });
  const response = await app.inject({
    method: "POST", url: "/api/v1/claim-contradictions",
    headers: { authorization: "Bearer test-token" }, payload
  });
  assert.equal(response.statusCode, 503);
  await app.close();
});
