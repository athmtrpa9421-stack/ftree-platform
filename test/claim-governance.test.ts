import assert from "node:assert/strict";
import test from "node:test";
import type { QueryResult, QueryResultRow } from "pg";
import type { UserTransaction } from "../src/db/tenant.js";
import type { UserTransactionRunner } from "../src/routes/resources.js";
import { createClaimGovernanceTransition, type ClaimGovernanceEventRecord, type ClaimGovernanceEvidenceRecord } from "../src/domain/claim-governance.js";
import { InputValidationError } from "../src/domain/errors.js";
import { buildApp } from "../src/app.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const CLAIM_ID = "22222222-2222-4222-8222-222222222222";
const EVIDENCE_ID = "33333333-3333-4333-8333-333333333333";
const EVENT_ID = "44444444-4444-4444-8444-444444444444";

const event: ClaimGovernanceEventRecord = {
  id: EVENT_ID, claim_id: CLAIM_ID, previous_status: "proposed", new_status: "supported",
  decision_type: "lifecycle_transition", rationale: "Evidence supports this transition.", created_at: "2026-12-20T00:00:00.000Z"
};
const evidence: ClaimGovernanceEvidenceRecord = {
  id: "55555555-5555-4555-8555-555555555555", event_id: EVENT_ID, claim_id: CLAIM_ID,
  evidence_id: EVIDENCE_ID, evidence_kind: "supports", excerpt: "Snapshot excerpt",
  locator: "section 1", assessment_notes: "fixture", created_at: "2026-12-20T00:00:00.000Z"
};
function qr<R extends QueryResultRow>(rows: R[], command = "SELECT"): QueryResult<R> {
  return { rows, command, rowCount: rows.length, oid: 0, fields: [] } as unknown as QueryResult<R>;
}
function harness(options: { noEvent?: boolean; failCode?: string; fail?: boolean } = {}) {
  const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
  const tx: UserTransaction = {
    userId: USER_ID,
    async query<R extends QueryResultRow = QueryResultRow>(sql: string, values?: readonly unknown[]): Promise<QueryResult<R>> {
      calls.push({ sql, values });
      if (options.failCode) throw Object.assign(new Error("db function"), { code: options.failCode });
      if (options.fail) throw new Error("offline");
      if (sql.includes("ftree_govern_claim_v1")) return qr([{ event_id: EVENT_ID } as unknown as R]);
      if (sql.includes("FROM public.claim_governance_events")) return qr(options.noEvent ? [] : [event as unknown as R]);
      if (sql.includes("FROM public.claim_governance_evidence")) return qr([evidence as unknown as R]);
      throw new Error("Unexpected SQL");
    }
  };
  const app = buildApp({
    logger: false,
    authVerifier: async () => ({ id: USER_ID, issuer: "https://issuer.example", audience: "ftree-test" }),
    resourceTransaction: (async (_request, work) => work(tx)) as UserTransactionRunner
  });
  return { app, calls, tx };
}
const payload = { claim_id: CLAIM_ID, new_status: "supported" as const, rationale: "Evidence supports this transition.", evidence_ids: [EVIDENCE_ID] };

test("createClaimGovernanceTransition calls historical stored function and reads back event evidence", async () => {
  const { tx, calls } = harness();
  const result = await createClaimGovernanceTransition(tx, payload);
  assert.equal(result?.event.id, EVENT_ID);
  assert.equal(result?.event.previous_status, "proposed");
  assert.equal(result?.evidence[0]?.evidence_id, EVIDENCE_ID);
  assert.match(calls[0]?.sql ?? "", /ftree_govern_claim_v1/);
  assert.deepEqual(calls[0]?.values, [CLAIM_ID, "supported", payload.rationale, [EVIDENCE_ID]]);
  assert.deepEqual(calls[1]?.values, [EVENT_ID, USER_ID]);
  assert.deepEqual(calls[2]?.values, [EVENT_ID, USER_ID]);
});

test("createClaimGovernanceTransition rejects invalid and duplicate evidence IDs before SQL", async () => {
  const { tx, calls } = harness();
  await assert.rejects(createClaimGovernanceTransition(tx, { ...payload, claim_id: "bad" }), InputValidationError);
  await assert.rejects(createClaimGovernanceTransition(tx, { ...payload, evidence_ids: [EVIDENCE_ID, EVIDENCE_ID] }), InputValidationError);
  await assert.rejects(createClaimGovernanceTransition(tx, { ...payload, rationale: "short" }), InputValidationError);
  assert.equal(calls.length, 0);
});

test("POST /api/v1/claim-governance-transitions returns stored event and evidence snapshots", async () => {
  const { app, calls } = harness();
  try {
    const response = await app.inject({ method: "POST", url: "/api/v1/claim-governance-transitions", headers: { authorization: "Bearer test-token" }, payload });
    assert.equal(response.statusCode, 201, response.body);
    assert.equal(response.json().item.event.id, EVENT_ID);
    assert.equal(response.json().item.evidence[0].evidence_id, EVIDENCE_ID);
    assert.deepEqual(calls[0]?.values, [CLAIM_ID, "supported", payload.rationale, [EVIDENCE_ID]]);
  } finally { await app.close(); }
});

test("POST /api/v1/claim-governance-transitions requires authentication and strict request schema", async () => {
  const missing = harness();
  const unauth = await missing.app.inject({ method: "POST", url: "/api/v1/claim-governance-transitions", payload });
  assert.equal(unauth.statusCode, 401);
  assert.equal(missing.calls.length, 0);
  await missing.app.close();

  const invalid = harness();
  const bad = await invalid.app.inject({ method: "POST", url: "/api/v1/claim-governance-transitions", headers: { authorization: "Bearer test-token" }, payload: { ...payload, new_status: "deleted" } });
  assert.equal(bad.statusCode, 400);
  assert.equal(invalid.calls.length, 0);
  await invalid.app.close();
});

test("POST /api/v1/claim-governance-transitions maps missing claim, invalid transition and database outage", async () => {
  const missing = harness({ failCode: "42501" });
  const a = await missing.app.inject({ method: "POST", url: "/api/v1/claim-governance-transitions", headers: { authorization: "Bearer test-token" }, payload });
  assert.equal(a.statusCode, 404); await missing.app.close();

  const rejected = harness({ failCode: "P0001" });
  const b = await rejected.app.inject({ method: "POST", url: "/api/v1/claim-governance-transitions", headers: { authorization: "Bearer test-token" }, payload });
  assert.equal(b.statusCode, 400); await rejected.app.close();

  const offline = harness({ fail: true });
  const c = await offline.app.inject({ method: "POST", url: "/api/v1/claim-governance-transitions", headers: { authorization: "Bearer test-token" }, payload });
  assert.equal(c.statusCode, 503); await offline.app.close();
});
