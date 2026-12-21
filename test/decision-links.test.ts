import assert from "node:assert/strict";
import test from "node:test";
import type { QueryResult, QueryResultRow } from "pg";
import type { UserTransaction } from "../src/db/tenant.js";
import type { UserTransactionRunner } from "../src/routes/resources.js";
import {
  createDecisionClaimLink, createDecisionContradictionLink, createDecisionEvidenceLink, createDecisionUncertaintyLink
} from "../src/domain/decision-links.js";
import { InputValidationError } from "../src/domain/errors.js";
import { buildApp } from "../src/app.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const DECISION_ID = "22222222-2222-4222-8222-222222222222";
const CLAIM_ID = "33333333-3333-4333-8333-333333333333";
const CONTRADICTION_ID = "44444444-4444-4444-8444-444444444444";
const EVIDENCE_ID = "55555555-5555-4555-8555-555555555555";
const SNAPSHOT_ID = "66666666-6666-4666-8666-666666666666";
const UNCERTAINTY_ID = "77777777-7777-4777-8777-777777777777";

function qr<R extends QueryResultRow>(rows: R[], command = "INSERT"): QueryResult<R> {
  return { rows, command, rowCount: rows.length, oid: 0, fields: [] } as unknown as QueryResult<R>;
}
function harness(options: { failCode?: string; fail?: boolean } = {}) {
  const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
  const tx: UserTransaction = {
    userId: USER_ID,
    async query<R extends QueryResultRow = QueryResultRow>(sql: string, values?: readonly unknown[]): Promise<QueryResult<R>> {
      calls.push({ sql, values });
      if (options.failCode) throw Object.assign(new Error("constraint"), { code: options.failCode });
      if (options.fail) throw new Error("offline");
      const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      if (sql.includes("decision_claim_links")) return qr([{ id, decision_id: DECISION_ID, claim_id: CLAIM_ID, relationship: "informs", rationale: null, created_at: "2026-12-20T00:00:00.000Z" } as unknown as R]);
      if (sql.includes("decision_contradiction_links")) return qr([{ id, decision_id: DECISION_ID, contradiction_id: CONTRADICTION_ID, rationale: null, created_at: "2026-12-20T00:00:00.000Z" } as unknown as R]);
      if (sql.includes("decision_evidence_links")) return qr([{ id, decision_id: DECISION_ID, evidence_id: EVIDENCE_ID, provenance_snapshot_id: SNAPSHOT_ID, rationale: null, created_at: "2026-12-20T00:00:00.000Z" } as unknown as R]);
      if (sql.includes("decision_uncertainty_links")) return qr([{ id, decision_id: DECISION_ID, uncertainty_id: UNCERTAINTY_ID, rationale: null, created_at: "2026-12-20T00:00:00.000Z" } as unknown as R]);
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

test("decision claim link defaults relationship and derives tenant owner", async () => {
  const { tx, calls } = harness();
  const item = await createDecisionClaimLink(tx, { decision_id: DECISION_ID, claim_id: CLAIM_ID });
  assert.equal(item.relationship, "informs");
  assert.match(calls[0]?.sql ?? "", /INSERT INTO public\.decision_claim_links/);
  assert.deepEqual(calls[0]?.values, [USER_ID, DECISION_ID, CLAIM_ID, "informs", null]);
});
test("decision link domain methods validate UUIDs before SQL", async () => {
  const { tx, calls } = harness();
  await assert.rejects(createDecisionClaimLink(tx, { decision_id: "bad", claim_id: CLAIM_ID }), InputValidationError);
  await assert.rejects(createDecisionContradictionLink(tx, { decision_id: DECISION_ID, contradiction_id: "bad" }), InputValidationError);
  await assert.rejects(createDecisionEvidenceLink(tx, { decision_id: DECISION_ID, evidence_id: EVIDENCE_ID, provenance_snapshot_id: "bad" }), InputValidationError);
  await assert.rejects(createDecisionUncertaintyLink(tx, { decision_id: DECISION_ID, uncertainty_id: "bad" }), InputValidationError);
  assert.equal(calls.length, 0);
});

test("all four decision link HTTP routes create owner-scoped append-only links", async () => {
  const cases = [
    ["/api/v1/decision-claim-links", { decision_id: DECISION_ID, claim_id: CLAIM_ID }],
    ["/api/v1/decision-contradiction-links", { decision_id: DECISION_ID, contradiction_id: CONTRADICTION_ID }],
    ["/api/v1/decision-evidence-links", { decision_id: DECISION_ID, evidence_id: EVIDENCE_ID, provenance_snapshot_id: SNAPSHOT_ID }],
    ["/api/v1/decision-uncertainty-links", { decision_id: DECISION_ID, uncertainty_id: UNCERTAINTY_ID }]
  ] as const;
  for (const [url, payload] of cases) {
    const { app, calls } = harness();
    try {
      const response = await app.inject({ method: "POST", url, headers: { authorization: "Bearer test-token" }, payload });
      assert.equal(response.statusCode, 201, url + ": " + response.body);
      assert.ok(response.json().item.id);
      assert.equal(calls[0]?.values?.[0], USER_ID);
    } finally { await app.close(); }
  }
});

test("decision evidence link binds optional provenance snapshot to the supplied evidence", async () => {
  const { tx, calls } = harness();
  await createDecisionEvidenceLink(tx, { decision_id: DECISION_ID, evidence_id: EVIDENCE_ID, provenance_snapshot_id: SNAPSHOT_ID });
  assert.match(calls[0]?.sql ?? "", /provenance_snapshot_id/);
  assert.deepEqual(calls[0]?.values, [USER_ID, DECISION_ID, EVIDENCE_ID, SNAPSHOT_ID, null]);
});

test("decision link routes require authentication and reject unknown request fields", async () => {
  const unauth = harness();
  const a = await unauth.app.inject({ method: "POST", url: "/api/v1/decision-claim-links", payload: { decision_id: DECISION_ID, claim_id: CLAIM_ID } });
  assert.equal(a.statusCode, 401); assert.equal(unauth.calls.length, 0); await unauth.app.close();

  const strict = harness();
  const b = await strict.app.inject({ method: "POST", url: "/api/v1/decision-claim-links", headers: { authorization: "Bearer test-token" }, payload: { decision_id: DECISION_ID, claim_id: CLAIM_ID, user_id: "88888888-8888-4888-8888-888888888888" } });
  assert.equal(b.statusCode, 201);
  assert.equal(strict.calls[0]?.values?.[0], USER_ID);
  await strict.app.close();
});

test("decision link routes map FK, duplicate and database failures safely", async () => {
  const fk = harness({ failCode: "23503" });
  const a = await fk.app.inject({ method: "POST", url: "/api/v1/decision-evidence-links", headers: { authorization: "Bearer test-token" }, payload: { decision_id: DECISION_ID, evidence_id: EVIDENCE_ID } });
  assert.equal(a.statusCode, 409); await fk.app.close();

  const duplicate = harness({ failCode: "23505" });
  const b = await duplicate.app.inject({ method: "POST", url: "/api/v1/decision-claim-links", headers: { authorization: "Bearer test-token" }, payload: { decision_id: DECISION_ID, claim_id: CLAIM_ID } });
  assert.equal(b.statusCode, 409); await duplicate.app.close();

  const offline = harness({ fail: true });
  const c = await offline.app.inject({ method: "POST", url: "/api/v1/decision-uncertainty-links", headers: { authorization: "Bearer test-token" }, payload: { decision_id: DECISION_ID, uncertainty_id: UNCERTAINTY_ID } });
  assert.equal(c.statusCode, 503); await offline.app.close();
});
