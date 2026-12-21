import assert from "node:assert/strict";
import test from "node:test";
import type { QueryResult, QueryResultRow } from "pg";
import type { UserTransaction } from "../src/db/tenant.js";
import type { UserTransactionRunner } from "../src/routes/resources.js";
import {
  createContradictionEvidence,
  type ContradictionEvidenceRecord,
  type CreateContradictionEvidenceInput
} from "../src/domain/contradiction-evidence.js";
import { InputValidationError } from "../src/domain/errors.js";
import { buildApp } from "../src/app.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const CONTRADICTION_ID = "22222222-2222-4222-8222-222222222222";
const EVIDENCE_ID = "33333333-3333-4333-8333-333333333333";
const CLAIM_A = "44444444-4444-4444-8444-444444444444";
const LINK_ID = "99999999-9999-4999-8999-999999999999";
const payload: CreateContradictionEvidenceInput = {
  contradiction_id: CONTRADICTION_ID,
  evidence_id: EVIDENCE_ID
};

function createHarness(options: { fail?: boolean; failCode?: string; noMatch?: boolean } = {}) {
  const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
  const tx: UserTransaction = {
    userId: USER_ID,
    async query<R extends QueryResultRow = QueryResultRow>(sql: string, values?: readonly unknown[]): Promise<QueryResult<R>> {
      calls.push({ sql, values });
      if (options.failCode) throw Object.assign(new Error("constraint"), { code: options.failCode });
      if (options.fail) throw new Error("database offline");
      if (options.noMatch) return { rows: [], command: "INSERT", rowCount: 0, oid: 0, fields: [] };
      const row: ContradictionEvidenceRecord = {
        id: LINK_ID,
        contradiction_id: CONTRADICTION_ID,
        evidence_id: EVIDENCE_ID,
        evidence_claim_id: CLAIM_A,
        evidence_kind: "supports",
        excerpt_snapshot: "The source passage supports claim A.",
        locator_snapshot: "page 12",
        assessment_notes_snapshot: "Direct quotation checked.",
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

test("createContradictionEvidence derives owner and copies evidence snapshots in SQL", async () => {
  const { tx, calls } = createHarness();
  const item = await createContradictionEvidence(tx, payload);
  assert.equal(item?.id, LINK_ID);
  assert.match(calls[0]?.sql ?? "", /INSERT INTO public\.contradiction_evidence/);
  assert.match(calls[0]?.sql ?? "", /e\.claim_id IN \(c\.claim_a_id, c\.claim_b_id\)/);
  assert.match(calls[0]?.sql ?? "", /e\.evidence_kind, e\.excerpt, e\.locator, e\.assessment_notes/);
  assert.deepEqual(calls[0]?.values, [USER_ID, CONTRADICTION_ID, EVIDENCE_ID]);
});

test("createContradictionEvidence rejects invalid UUIDs before SQL", async () => {
  const { tx, calls } = createHarness();
  await assert.rejects(createContradictionEvidence(tx, { ...payload, evidence_id: "bad" }), InputValidationError);
  assert.equal(calls.length, 0);
});

test("createContradictionEvidence returns null when contradiction/evidence is missing, cross-tenant or evidence claim is unrelated", async () => {
  const { tx, calls } = createHarness({ noMatch: true });
  const item = await createContradictionEvidence(tx, payload);
  assert.equal(item, null);
  assert.match(calls[0]?.sql ?? "", /e\.claim_id IN \(c\.claim_a_id, c\.claim_b_id\)/);
});

test("POST /api/v1/contradiction-evidence creates a same-tenant matching evidence snapshot link", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST", url: "/api/v1/contradiction-evidence",
    headers: { authorization: "Bearer test-token" }, payload
  });
  assert.equal(response.statusCode, 201);
  assert.equal(response.json().item.id, LINK_ID);
  assert.equal(calls[0]?.values?.[0], USER_ID);
  await app.close();
});

test("POST /api/v1/contradiction-evidence ignores caller-supplied owner and snapshot fields", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST", url: "/api/v1/contradiction-evidence",
    headers: { authorization: "Bearer test-token" },
    payload: { ...payload, user_id: "88888888-8888-4888-8888-888888888888", excerpt_snapshot: "forged" }
  });
  assert.equal(response.statusCode, 201);
  assert.deepEqual(calls[0]?.values, [USER_ID, CONTRADICTION_ID, EVIDENCE_ID]);
  await app.close();
});

test("POST /api/v1/contradiction-evidence requires authentication", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({ method: "POST", url: "/api/v1/contradiction-evidence", payload });
  assert.equal(response.statusCode, 401);
  assert.equal(calls.length, 0);
  await app.close();
});

test("POST /api/v1/contradiction-evidence maps unmatched evidence and missing parents to 409", async () => {
  const { app } = createHarness({ noMatch: true });
  const response = await app.inject({
    method: "POST", url: "/api/v1/contradiction-evidence",
    headers: { authorization: "Bearer test-token" }, payload
  });
  assert.equal(response.statusCode, 409);
  await app.close();
});

test("POST /api/v1/contradiction-evidence maps FK and duplicate conflicts to 409", async () => {
  for (const failCode of ["23503", "23505"]) {
    const { app } = createHarness({ failCode });
    const response = await app.inject({
      method: "POST", url: "/api/v1/contradiction-evidence",
      headers: { authorization: "Bearer test-token" }, payload
    });
    assert.equal(response.statusCode, 409);
    await app.close();
  }
});

test("POST /api/v1/contradiction-evidence fails closed when database is unavailable", async () => {
  const { app } = createHarness({ fail: true });
  const response = await app.inject({
    method: "POST", url: "/api/v1/contradiction-evidence",
    headers: { authorization: "Bearer test-token" }, payload
  });
  assert.equal(response.statusCode, 503);
  await app.close();
});
