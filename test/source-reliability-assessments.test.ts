import assert from "node:assert/strict";
import test from "node:test";
import type { QueryResult, QueryResultRow } from "pg";
import type { UserTransaction } from "../src/db/tenant.js";
import type { UserTransactionRunner } from "../src/routes/resources.js";
import {
  createSourceReliabilityAssessment,
  type CreateSourceReliabilityAssessmentInput,
  type SourceReliabilityAssessmentRecord
} from "../src/domain/source-reliability-assessments.js";
import { InputValidationError } from "../src/domain/errors.js";
import { buildApp } from "../src/app.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const SOURCE_ID = "22222222-2222-4222-8222-222222222222";
const ASSESSMENT_ID = "77777777-7777-4777-8777-777777777777";
const payload: CreateSourceReliabilityAssessmentInput = {
  source_id: SOURCE_ID,
  reliability_score: 0.82,
  rationale: "Publisher has a documented editorial review process.",
  methodology_version: "reliability-v1",
  assessment_basis: { authority: 0.9, transparency: 0.8 }
};

function createHarness(options: { fail?: boolean; failCode?: string } = {}) {
  const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
  const tx: UserTransaction = {
    userId: USER_ID,
    async query<R extends QueryResultRow = QueryResultRow>(sql: string, values?: readonly unknown[]): Promise<QueryResult<R>> {
      calls.push({ sql, values });
      if (options.failCode) throw Object.assign(new Error("constraint"), { code: options.failCode });
      if (options.fail) throw new Error("database offline");
      const row: SourceReliabilityAssessmentRecord = {
        id: ASSESSMENT_ID,
        source_id: SOURCE_ID,
        reliability_score: 0.82,
        rationale: payload.rationale,
        methodology_version: payload.methodology_version,
        assessment_basis: payload.assessment_basis!,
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

test("createSourceReliabilityAssessment derives owner and inserts validated methodology data", async () => {
  const { tx, calls } = createHarness();
  const item = await createSourceReliabilityAssessment(tx, payload);
  assert.equal(item.id, ASSESSMENT_ID);
  assert.match(calls[0]?.sql ?? "", /INSERT INTO public\.source_reliability_assessments/);
  assert.deepEqual(calls[0]?.values, [
    USER_ID, SOURCE_ID, 0.82, payload.rationale, payload.methodology_version,
    JSON.stringify(payload.assessment_basis)
  ]);
});

test("createSourceReliabilityAssessment rejects invalid source UUID and score before SQL", async () => {
  const { tx, calls } = createHarness();
  await assert.rejects(createSourceReliabilityAssessment(tx, { ...payload, source_id: "bad" }), InputValidationError);
  await assert.rejects(createSourceReliabilityAssessment(tx, { ...payload, reliability_score: -0.1 }), InputValidationError);
  await assert.rejects(createSourceReliabilityAssessment(tx, { ...payload, reliability_score: 1.1 }), InputValidationError);
  await assert.rejects(createSourceReliabilityAssessment(tx, { ...payload, reliability_score: Number.NaN }), InputValidationError);
  assert.equal(calls.length, 0);
});

test("createSourceReliabilityAssessment rejects blank or oversized rationale and methodology", async () => {
  const { tx, calls } = createHarness();
  await assert.rejects(createSourceReliabilityAssessment(tx, { ...payload, rationale: "  short " }), InputValidationError);
  await assert.rejects(createSourceReliabilityAssessment(tx, { ...payload, methodology_version: " " }), InputValidationError);
  await assert.rejects(createSourceReliabilityAssessment(tx, { ...payload, methodology_version: "v".repeat(101) }), InputValidationError);
  assert.equal(calls.length, 0);
});

test("createSourceReliabilityAssessment accepts only bounded JSON object basis", async () => {
  const { tx, calls } = createHarness();
  await assert.rejects(createSourceReliabilityAssessment(tx, { ...payload, assessment_basis: [] as unknown as Record<string, unknown> }), InputValidationError);
  await assert.rejects(createSourceReliabilityAssessment(tx, { ...payload, assessment_basis: { data: "x".repeat(17 * 1024) } }), InputValidationError);
  assert.equal(calls.length, 0);
  const item = await createSourceReliabilityAssessment(tx, { ...payload, assessment_basis: undefined });
  assert.equal(item.id, ASSESSMENT_ID);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.values?.[5], "{}");
});

test("POST /api/v1/source-reliability-assessments creates an owner-scoped assessment", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST", url: "/api/v1/source-reliability-assessments",
    headers: { authorization: "Bearer test-token" }, payload
  });
  assert.equal(response.statusCode, 201);
  assert.equal(response.json().item.id, ASSESSMENT_ID);
  assert.equal(calls[0]?.values?.[0], USER_ID);
  await app.close();
});

test("POST /api/v1/source-reliability-assessments never trusts caller user_id", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST", url: "/api/v1/source-reliability-assessments",
    headers: { authorization: "Bearer test-token" },
    payload: { ...payload, user_id: "88888888-8888-4888-8888-888888888888" }
  });
  assert.equal(response.statusCode, 201);
  assert.equal(calls[0]?.values?.[0], USER_ID);
  await app.close();
});

test("POST /api/v1/source-reliability-assessments requires authentication", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({ method: "POST", url: "/api/v1/source-reliability-assessments", payload });
  assert.equal(response.statusCode, 401);
  assert.equal(calls.length, 0);
  await app.close();
});

test("POST /api/v1/source-reliability-assessments maps missing source and DB failure safely", async () => {
  const missing = createHarness({ failCode: "23503" });
  const missingResponse = await missing.app.inject({
    method: "POST", url: "/api/v1/source-reliability-assessments",
    headers: { authorization: "Bearer test-token" }, payload
  });
  assert.equal(missingResponse.statusCode, 409);
  await missing.app.close();

  const unavailable = createHarness({ fail: true });
  const unavailableResponse = await unavailable.app.inject({
    method: "POST", url: "/api/v1/source-reliability-assessments",
    headers: { authorization: "Bearer test-token" }, payload
  });
  assert.equal(unavailableResponse.statusCode, 503);
  await unavailable.app.close();
});

test("POST /api/v1/source-reliability-assessments rejects invalid request schema", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST", url: "/api/v1/source-reliability-assessments",
    headers: { authorization: "Bearer test-token" },
    payload: { ...payload, reliability_score: 2 }
  });
  assert.equal(response.statusCode, 400);
  assert.equal(calls.length, 0);
  await app.close();
});
