import assert from "node:assert/strict";
import test from "node:test";
import type { QueryResult, QueryResultRow } from "pg";
import type { UserTransaction } from "../src/db/tenant.js";
import type { UserTransactionRunner } from "../src/routes/resources.js";
import {
  createUncertaintyObservation,
  type CreateUncertaintyObservationInput,
  type UncertaintyObservationRecord
} from "../src/domain/uncertainty-observations.js";
import { InputValidationError } from "../src/domain/errors.js";
import { buildApp } from "../src/app.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const CLAIM_ID = "22222222-2222-4222-8222-222222222222";
const OBSERVATION_ID = "33333333-3333-4333-8333-333333333333";

function createTx(options: { fail?: boolean; failCode?: string } = {}) {
  const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
  const tx: UserTransaction = {
    userId: USER_ID,
    async query<R extends QueryResultRow = QueryResultRow>(sql: string, values?: readonly unknown[]): Promise<QueryResult<R>> {
      calls.push({ sql, values });
      if (options.failCode) throw Object.assign(new Error("database constraint"), { code: options.failCode });
      if (options.fail) throw new Error("database offline");
      const row: UncertaintyObservationRecord = {
        id: OBSERVATION_ID, claim_id: CLAIM_ID, observation_type: "evidence_gap",
        severity: "0.7", description: "No independent source confirms this claim.",
        created_at: "2026-12-20T00:00:00.000Z"
      };
      return { rows: [row] as unknown as R[], command: "INSERT", rowCount: 1, oid: 0, fields: [] };
    }
  };
  return { tx, calls };
}

function createHarness(options: { fail?: boolean; failCode?: string } = {}) {
  const fake = createTx(options);
  const runner: UserTransactionRunner = async (_request, work) => work(fake.tx);
  const app = buildApp({
    logger: false,
    authVerifier: async () => ({ id: USER_ID, issuer: "https://issuer.example", audience: "ftree-test" }),
    resourceTransaction: runner
  });
  return { app, calls: fake.calls };
}

const auth = { authorization: "Bearer test-token" };
const payload: CreateUncertaintyObservationInput = {
  claim_id: CLAIM_ID,
  observation_type: "evidence_gap",
  severity: 0.7,
  description: " No independent source confirms this claim. "
};

test("createUncertaintyObservation derives owner and normalizes description", async () => {
  const fake = createTx();
  const item = await createUncertaintyObservation(fake.tx, payload);
  assert.equal(item.id, OBSERVATION_ID);
  assert.match(fake.calls[0]?.sql ?? "", /INSERT INTO public\.uncertainty_observations/);
  assert.deepEqual(fake.calls[0]?.values, [USER_ID, CLAIM_ID, "evidence_gap", 0.7, "No independent source confirms this claim."]);
});

test("createUncertaintyObservation rejects invalid UUID, type, severity and description before SQL", async () => {
  const fake = createTx();
  await assert.rejects(createUncertaintyObservation(fake.tx, { ...payload, claim_id: "bad" }), InputValidationError);
  await assert.rejects(createUncertaintyObservation(fake.tx, { ...payload, observation_type: "unknown" as never }), InputValidationError);
  await assert.rejects(createUncertaintyObservation(fake.tx, { ...payload, severity: 1.1 }), InputValidationError);
  await assert.rejects(createUncertaintyObservation(fake.tx, { ...payload, severity: Number.NaN }), InputValidationError);
  await assert.rejects(createUncertaintyObservation(fake.tx, { ...payload, description: "too short" }), InputValidationError);
  assert.equal(fake.calls.length, 0);
});

test("POST /api/v1/uncertainty-observations creates an owner-scoped observation", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({ method: "POST", url: "/api/v1/uncertainty-observations", headers: auth, payload });
  assert.equal(response.statusCode, 201);
  assert.equal(response.json().item.id, OBSERVATION_ID);
  assert.equal(calls[0]?.values?.[0], USER_ID);
  await app.close();
});

test("POST /api/v1/uncertainty-observations ignores caller-supplied user_id and uses verified owner", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({ method: "POST", url: "/api/v1/uncertainty-observations", headers: auth, payload: { ...payload, user_id: "44444444-4444-4444-8444-444444444444" } });
  assert.equal(response.statusCode, 201);
  assert.equal(calls[0]?.values?.[0], USER_ID);
  assert.notEqual(calls[0]?.values?.[0], "44444444-4444-4444-8444-444444444444");
  await app.close();
});

test("POST /api/v1/uncertainty-observations requires authentication", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({ method: "POST", url: "/api/v1/uncertainty-observations", payload });
  assert.equal(response.statusCode, 401);
  assert.equal(calls.length, 0);
  await app.close();
});

test("POST /api/v1/uncertainty-observations maps missing or cross-tenant claims to 409", async () => {
  const { app } = createHarness({ failCode: "23503" });
  const response = await app.inject({ method: "POST", url: "/api/v1/uncertainty-observations", headers: auth, payload });
  assert.equal(response.statusCode, 409);
  assert.deepEqual(response.json(), { error: "claim_not_found" });
  await app.close();
});

test("POST /api/v1/uncertainty-observations fails closed when database is unavailable", async () => {
  const { app } = createHarness({ fail: true });
  const response = await app.inject({ method: "POST", url: "/api/v1/uncertainty-observations", headers: auth, payload });
  assert.equal(response.statusCode, 503);
  await app.close();
});
