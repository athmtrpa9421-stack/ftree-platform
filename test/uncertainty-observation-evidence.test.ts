import assert from "node:assert/strict";
import test from "node:test";
import type { QueryResult, QueryResultRow } from "pg";
import type { UserTransaction } from "../src/db/tenant.js";
import type { UserTransactionRunner } from "../src/routes/resources.js";
import {
  createUncertaintyObservationEvidence,
  type CreateUncertaintyObservationEvidenceInput,
  type UncertaintyObservationEvidenceRecord
} from "../src/domain/uncertainty-observation-evidence.js";
import { InputValidationError } from "../src/domain/errors.js";
import { buildApp } from "../src/app.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const OBSERVATION_ID = "33333333-3333-4333-8333-333333333333";
const EVIDENCE_ID = "44444444-4444-4444-8444-444444444444";
const LINK_ID = "55555555-5555-4555-8555-555555555555";

function createTx(options: { fail?: boolean; failCode?: string; noMatch?: boolean } = {}) {
  const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
  const tx: UserTransaction = {
    userId: USER_ID,
    async query<R extends QueryResultRow = QueryResultRow>(sql: string, values?: readonly unknown[]): Promise<QueryResult<R>> {
      calls.push({ sql, values });
      if (options.failCode) throw Object.assign(new Error("database constraint"), { code: options.failCode });
      if (options.fail) throw new Error("database offline");
      const row: UncertaintyObservationEvidenceRecord = {
        id: LINK_ID,
        observation_id: OBSERVATION_ID,
        evidence_id: EVIDENCE_ID,
        evidence_kind: "supports",
        excerpt_snapshot: "A captured source excerpt.",
        locator_snapshot: "page 4",
        assessment_notes_snapshot: "Directly relevant to the claim.",
        created_at: "2026-12-20T00:00:00.000Z"
      };
      return {
        rows: options.noMatch ? [] : [row] as unknown as R[],
        command: "INSERT",
        rowCount: options.noMatch ? 0 : 1,
        oid: 0,
        fields: []
      };
    }
  };
  return { tx, calls };
}

function createHarness(options: { fail?: boolean; failCode?: string; noMatch?: boolean } = {}) {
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
const payload: CreateUncertaintyObservationEvidenceInput = {
  observation_id: OBSERVATION_ID,
  evidence_id: EVIDENCE_ID
};

test("createUncertaintyObservationEvidence derives owner and snapshots source evidence", async () => {
  const fake = createTx();
  const item = await createUncertaintyObservationEvidence(fake.tx, payload);
  assert.equal(item?.id, LINK_ID);
  assert.match(fake.calls[0]?.sql ?? "", /INSERT INTO public\.uncertainty_observation_evidence/);
  assert.match(fake.calls[0]?.sql ?? "", /e\.claim_id = o\.claim_id/);
  assert.match(fake.calls[0]?.sql ?? "", /e\.excerpt, e\.locator, e\.assessment_notes/);
  assert.deepEqual(fake.calls[0]?.values, [USER_ID, OBSERVATION_ID, EVIDENCE_ID]);
  assert.equal(item?.excerpt_snapshot, "A captured source excerpt.");
});

test("createUncertaintyObservationEvidence rejects invalid UUIDs before SQL", async () => {
  const fake = createTx();
  await assert.rejects(
    createUncertaintyObservationEvidence(fake.tx, { ...payload, observation_id: "bad" }),
    InputValidationError
  );
  await assert.rejects(
    createUncertaintyObservationEvidence(fake.tx, { ...payload, evidence_id: "bad" }),
    InputValidationError
  );
  assert.equal(fake.calls.length, 0);
});

test("createUncertaintyObservationEvidence returns null when rows are missing or claims differ", async () => {
  const fake = createTx({ noMatch: true });
  assert.equal(await createUncertaintyObservationEvidence(fake.tx, payload), null);
  assert.equal(fake.calls.length, 1);
});

test("POST /api/v1/uncertainty-observation-evidence creates an owner-scoped snapshot link", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/uncertainty-observation-evidence",
    headers: auth,
    payload
  });
  assert.equal(response.statusCode, 201);
  assert.equal(response.json().item.id, LINK_ID);
  assert.equal(calls[0]?.values?.[0], USER_ID);
  await app.close();
});

test("POST /api/v1/uncertainty-observation-evidence never trusts caller user_id", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/uncertainty-observation-evidence",
    headers: auth,
    payload: { ...payload, user_id: "66666666-6666-4666-8666-666666666666" }
  });
  assert.equal(response.statusCode, 201);
  assert.equal(calls[0]?.values?.[0], USER_ID);
  await app.close();
});

test("POST /api/v1/uncertainty-observation-evidence requires authentication", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/uncertainty-observation-evidence",
    payload
  });
  assert.equal(response.statusCode, 401);
  assert.equal(calls.length, 0);
  await app.close();
});

test("POST /api/v1/uncertainty-observation-evidence maps missing or cross-tenant rows to 409", async () => {
  const { app } = createHarness({ noMatch: true });
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/uncertainty-observation-evidence",
    headers: auth,
    payload
  });
  assert.equal(response.statusCode, 409);
  await app.close();
});

test("POST /api/v1/uncertainty-observation-evidence maps FK and duplicate conflicts to 409", async () => {
  const missing = createHarness({ failCode: "23503" });
  const missingResponse = await missing.app.inject({
    method: "POST",
    url: "/api/v1/uncertainty-observation-evidence",
    headers: auth,
    payload
  });
  assert.equal(missingResponse.statusCode, 409);
  await missing.app.close();

  const duplicate = createHarness({ failCode: "23505" });
  const duplicateResponse = await duplicate.app.inject({
    method: "POST",
    url: "/api/v1/uncertainty-observation-evidence",
    headers: auth,
    payload
  });
  assert.equal(duplicateResponse.statusCode, 409);
  assert.deepEqual(duplicateResponse.json(), { error: "observation_evidence_link_exists" });
  await duplicate.app.close();
});

test("POST /api/v1/uncertainty-observation-evidence fails closed when database is unavailable", async () => {
  const { app } = createHarness({ fail: true });
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/uncertainty-observation-evidence",
    headers: auth,
    payload
  });
  assert.equal(response.statusCode, 503);
  await app.close();
});
