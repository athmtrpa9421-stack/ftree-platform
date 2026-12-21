import assert from "node:assert/strict";
import test from "node:test";
import type { QueryResult, QueryResultRow } from "pg";
import { buildApp } from "../src/app.js";
import type { UserTransaction } from "../src/db/tenant.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const CLAIM_ID = "22222222-2222-4222-8222-222222222222";
const ASSESSMENT_ID = "33333333-3333-4333-8333-333333333333";
const EVIDENCE_ID = "44444444-4444-4444-8444-444444444444";

const assessment = {
  id: ASSESSMENT_ID,
  user_id: USER_ID,
  claim_id: CLAIM_ID,
  evidence_count: 1,
  supporting_weight: "0.575",
  contradicting_weight: "0",
  contextual_weight: "0",
  average_quality_score: "0.575",
  confidence_score: "57.5",
  evidence_coverage_score: "100",
  contradiction_level: "0",
  uncertainty_score: "42.5",
  direction: "supporting" as const,
  outcome: "supporting" as const,
  methodology_version: "1.0",
  rationale: { formula: "100 * abs(S-D)/(S+D+K) * Q" },
  created_at: "2026-12-20T00:00:00.000Z"
};

const evidence = {
  id: "55555555-5555-4555-8555-555555555555",
  evidence_id: EVIDENCE_ID,
  evidence_kind: "supports" as const,
  source_id: "66666666-6666-4666-8666-666666666666",
  source_title: "Fixture source",
  source_url: "https://example.com/source",
  source_fingerprint: "sha256-fixture",
  reliability: "0.5",
  relevance: "0.5",
  directness: "0.5",
  recency: "0.5",
  source_independence: "1",
  quality_score: "0.575",
  excerpt_snapshot: "Evidence snapshot",
  created_at: "2026-12-20T00:00:00.000Z"
};

function queryResult<R extends QueryResultRow>(rows: R[]): QueryResult<R> {
  return { rows, command: "SELECT", rowCount: rows.length, oid: 0, fields: [] } as unknown as QueryResult<R>;
}

function createHarness(options: { failCode?: string } = {}) {
  const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
  const tx: UserTransaction = {
    userId: USER_ID,
    async query<R extends QueryResultRow = QueryResultRow>(sql: string, values?: readonly unknown[]): Promise<QueryResult<R>> {
      calls.push({ sql, values });
      if (options.failCode) throw Object.assign(new Error("database function error"), { code: options.failCode });
      if (sql.includes("ftree_assess_claim_v1")) {
        return queryResult([{ assessment_id: ASSESSMENT_ID } as unknown as R]);
      }
      if (sql.includes("FROM public.claim_assessments")) {
        return queryResult([assessment as unknown as R]);
      }
      if (sql.includes("FROM public.claim_assessment_evidence")) {
        return queryResult([evidence as unknown as R]);
      }
      throw new Error("Unexpected SQL in claim assessment test");
    }
  };
  const app = buildApp({
    logger: false,
    authVerifier: async () => ({ id: USER_ID, issuer: "https://issuer.example", audience: "ftree-test" }),
    resourceTransaction: async (_request, work) => work(tx)
  });
  return { app, calls };
}

test("POST /api/v1/claim-assessments calls the historical database function and returns immutable evidence snapshots", async () => {
  const { app, calls } = createHarness();
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/claim-assessments",
      headers: { authorization: "Bearer test-token" },
      payload: { claim_id: CLAIM_ID, user_id: "77777777-7777-4777-8777-777777777777", confidence_score: 100, supporting_weight: 999, factor_overrides: { reliability: 1 } }
    });
    assert.equal(response.statusCode, 201, response.body);
    const body = response.json();
    assert.equal(body.item.assessment.id, ASSESSMENT_ID);
    assert.equal(body.item.assessment.methodology_version, "1.0");
    assert.equal(body.item.evidence.length, 1);
    assert.equal(body.item.evidence[0].evidence_id, EVIDENCE_ID);
    assert.match(calls[0]?.sql ?? "", /public\.ftree_assess_claim_v1/);
    assert.deepEqual(calls[0]?.values, [CLAIM_ID]);
    assert.deepEqual(calls[1]?.values, [ASSESSMENT_ID, USER_ID]);
    assert.deepEqual(calls[2]?.values, [ASSESSMENT_ID, USER_ID]);
  } finally {
    await app.close();
  }
});

test("POST /api/v1/claim-assessments requires authentication", async () => {
  const { app, calls } = createHarness();
  try {
    const response = await app.inject({ method: "POST", url: "/api/v1/claim-assessments", payload: { claim_id: CLAIM_ID } });
    assert.equal(response.statusCode, 401);
    assert.equal(calls.length, 0);
  } finally {
    await app.close();
  }
});

test("POST /api/v1/claim-assessments rejects malformed claim IDs before database access", async () => {
  const { app, calls } = createHarness();
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/claim-assessments",
      headers: { authorization: "Bearer test-token" },
      payload: { claim_id: "not-a-uuid" }
    });
    assert.equal(response.statusCode, 400);
    assert.equal(calls.length, 0);
  } finally {
    await app.close();
  }
});

test("POST /api/v1/claim-assessments hides missing and cross-tenant claims", async () => {
  const { app } = createHarness({ failCode: "P0002" });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/claim-assessments",
      headers: { authorization: "Bearer test-token" },
      payload: { claim_id: CLAIM_ID }
    });
    assert.equal(response.statusCode, 404);
    assert.deepEqual(response.json(), { error: "claim_not_found" });
  } finally {
    await app.close();
  }
});
