import assert from "node:assert/strict";
import test from "node:test";
import type { QueryResult, QueryResultRow } from "pg";
import type { UserTransaction } from "../src/db/tenant.js";
import type { UserTransactionRunner } from "../src/routes/resources.js";
import {
  createEvidenceRecord,
  type EvidenceRecord, type CreateEvidenceRecordInput
} from "../src/domain/evidence-records.js";
import { InputValidationError } from "../src/domain/errors.js";
import { buildApp } from "../src/app.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const CLAIM_ID = "22222222-2222-4222-8222-222222222222";
const SOURCE_ID = "33333333-3333-4333-8333-333333333333";
const EVIDENCE_ID = "44444444-4444-4444-8444-444444444444";

function createTx(options: { fail?: boolean; failCode?: string } = {}) {
  const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
  const tx: UserTransaction = {
    userId: USER_ID,
    async query<R extends QueryResultRow = QueryResultRow>(
      sql: string,
      values?: readonly unknown[]
    ): Promise<QueryResult<R>> {
      calls.push({ sql, values });
      if (options.failCode) throw Object.assign(new Error("foreign key violation"), { code: options.failCode });
      if (options.fail) throw new Error("database offline");
      const row: EvidenceRecord = {
        id: EVIDENCE_ID,
        claim_id: CLAIM_ID,
        source_id: SOURCE_ID,
        evidence_kind: "supports",
        excerpt: "The documented behavior matches the claim.",
        locator: "section-4",
        assessment_notes: "Direct technical evidence.",
        collected_at: "2026-12-20T00:00:00.000Z",
        created_at: "2026-12-20T00:00:00.000Z"
      };
      return {
        rows: [row] as unknown as R[],
        command: "INSERT",
        rowCount: 1,
        oid: 0,
        fields: []
      };
    }
  };
  return { tx, calls };
}

function createHarness(options: { fail?: boolean; failCode?: string } = {}) {
  const fake = createTx(options);
  const runner: UserTransactionRunner = async (_request, work) => work(fake.tx);
  const app = buildApp({
    logger: false,
    authVerifier: async () => ({
      id: USER_ID,
      issuer: "https://issuer.example",
      audience: "ftree-test"
    }),
    resourceTransaction: runner
  });
  return { app, calls: fake.calls };
}

const auth = { authorization: "Bearer test-token" };
const payload: CreateEvidenceRecordInput = {
  claim_id: CLAIM_ID,
  source_id: SOURCE_ID,
  evidence_kind: "supports",
  excerpt: " The documented behavior matches the claim. ",
  locator: " section-4 ",
  assessment_notes: " Direct technical evidence. ",
  collected_at: "2026-12-20T06:30:00+06:30"
};

test("createEvidenceRecord derives owner and normalizes evidence fields", async () => {
  const fake = createTx();
  const item = await createEvidenceRecord(fake.tx, payload);
  assert.equal(item.id, EVIDENCE_ID);
  assert.match(fake.calls[0]?.sql ?? "", /INSERT INTO public\.evidence_records/);
  assert.deepEqual(fake.calls[0]?.values, [
    USER_ID,
    CLAIM_ID,
    SOURCE_ID,
    "supports",
    "The documented behavior matches the claim.",
    "section-4",
    "Direct technical evidence.",
    "2026-12-20T00:00:00.000Z"
  ]);
});

test("createEvidenceRecord rejects invalid UUIDs, evidence kinds and timestamps before SQL", async () => {
  const fake = createTx();
  await assert.rejects(
    createEvidenceRecord(fake.tx, { ...payload, claim_id: "not-a-uuid" }),
    InputValidationError
  );
  await assert.rejects(
    createEvidenceRecord(fake.tx, { ...payload, evidence_kind: "unverified" as never }),
    InputValidationError
  );
  await assert.rejects(
    createEvidenceRecord(fake.tx, { ...payload, collected_at: "not-a-date" }),
    InputValidationError
  );
  assert.equal(fake.calls.length, 0);
});

test("POST /api/v1/evidence-records creates an owner-scoped evidence record", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/evidence-records",
    headers: auth,
    payload
  });
  assert.equal(response.statusCode, 201);
  assert.equal(response.json().item.id, EVIDENCE_ID);
  assert.equal(calls[0]?.values?.[0], USER_ID);
  assert.deepEqual(calls[0]?.values?.slice(1, 4), [CLAIM_ID, SOURCE_ID, "supports"]);
  await app.close();
});

test("POST /api/v1/evidence-records never trusts caller-supplied user_id", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/evidence-records",
    headers: auth,
    payload: { ...payload, user_id: "55555555-5555-4555-8555-555555555555" }
  });
  assert.equal(response.statusCode, 201);
  assert.equal(calls[0]?.values?.[0], USER_ID);
  await app.close();
});

test("POST /api/v1/evidence-records requires authentication", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/evidence-records",
    payload
  });
  assert.equal(response.statusCode, 401);
  assert.equal(calls.length, 0);
  await app.close();
});

test("POST /api/v1/evidence-records maps missing or cross-tenant parents to 409", async () => {
  const { app } = createHarness({ failCode: "23503" });
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/evidence-records",
    headers: auth,
    payload
  });
  assert.equal(response.statusCode, 409);
  assert.deepEqual(response.json(), { error: "evidence_parent_not_found" });
  await app.close();
});

test("POST /api/v1/evidence-records fails closed when the database is unavailable", async () => {
  const { app } = createHarness({ fail: true });
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/evidence-records",
    headers: auth,
    payload
  });
  assert.equal(response.statusCode, 503);
  await app.close();
});
