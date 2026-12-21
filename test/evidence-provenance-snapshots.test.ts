import assert from "node:assert/strict";
import test from "node:test";
import type { QueryResult, QueryResultRow } from "pg";
import type { UserTransaction } from "../src/db/tenant.js";
import type { UserTransactionRunner } from "../src/routes/resources.js";
import {
  createEvidenceProvenanceSnapshot,
  type EvidenceProvenanceSnapshotRecord
} from "../src/domain/evidence-provenance-snapshots.js";
import { InputValidationError } from "../src/domain/errors.js";
import { buildApp } from "../src/app.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const EVIDENCE_ID = "22222222-2222-4222-8222-222222222222";
const SOURCE_ID = "33333333-3333-4333-8333-333333333333";
const SNAPSHOT_ID = "44444444-4444-4444-8444-444444444444";

const snapshot: EvidenceProvenanceSnapshotRecord = {
  id: SNAPSHOT_ID,
  evidence_id: EVIDENCE_ID,
  source_id: SOURCE_ID,
  evidence_kind: "supports",
  evidence_excerpt: "A captured evidence excerpt.",
  evidence_locator: "section 4.2",
  evidence_assessment_notes: "Synthetic fixture only.",
  source_title: "Network Standard",
  source_publisher: "Example Standards Body",
  source_type: "standard",
  source_url: "https://example.org/standard",
  source_version_label: "2026 edition",
  source_published_at: null,
  source_accessed_at: "2026-12-20T00:00:00.000Z",
  source_content_hash: "sha256:fixture",
  source_metadata: { edition: "2026" },
  snapshot_hash: "sha256:fixture",
  captured_at: "2026-12-20T00:00:00.000Z"
};

function queryResult<R extends QueryResultRow>(rows: R[], command = "SELECT"): QueryResult<R> {
  return { rows, command, rowCount: rows.length, oid: 0, fields: [] } as unknown as QueryResult<R>;
}

function createHarness(options: {
  noEvidence?: boolean;
  fail?: boolean;
  failCode?: string;
} = {}) {
  const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
  const tx: UserTransaction = {
    userId: USER_ID,
    async query<R extends QueryResultRow = QueryResultRow>(
      sql: string,
      values?: readonly unknown[]
    ): Promise<QueryResult<R>> {
      calls.push({ sql, values });
      if (options.failCode) throw Object.assign(new Error("constraint"), { code: options.failCode });
      if (options.fail) throw new Error("database offline");
      if (sql.includes("FOR SHARE OF e, s")) {
        return queryResult(options.noEvidence ? [] : [{ id: EVIDENCE_ID } as unknown as R]);
      }
      if (sql.includes("INSERT INTO public.evidence_provenance_snapshots")) {
        return queryResult([snapshot as unknown as R], "INSERT");
      }
      throw new Error("Unexpected SQL in evidence provenance snapshot test");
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

test("createEvidenceProvenanceSnapshot locks same-tenant evidence and source before snapshotting server-side values", async () => {
  const { tx, calls } = createHarness();
  const item = await createEvidenceProvenanceSnapshot(tx, { evidence_id: EVIDENCE_ID });
  assert.equal(item?.id, SNAPSHOT_ID);
  assert.match(calls[0]?.sql ?? "", /JOIN public\.research_sources/);
  assert.match(calls[0]?.sql ?? "", /e\.user_id = \$2/);
  assert.match(calls[0]?.sql ?? "", /FOR SHARE OF e, s/);
  assert.match(calls[1]?.sql ?? "", /INSERT INTO public\.evidence_provenance_snapshots/);
  assert.match(calls[1]?.sql ?? "", /s\.metadata, s\.content_hash/);
  assert.deepEqual(calls.map((call) => call.values), [
    [EVIDENCE_ID, USER_ID],
    [USER_ID, EVIDENCE_ID]
  ]);
});

test("createEvidenceProvenanceSnapshot rejects malformed evidence UUID before SQL", async () => {
  const { tx, calls } = createHarness();
  await assert.rejects(
    createEvidenceProvenanceSnapshot(tx, { evidence_id: "bad" }),
    InputValidationError
  );
  assert.equal(calls.length, 0);
});

test("createEvidenceProvenanceSnapshot returns null for missing or cross-tenant evidence/source", async () => {
  const { tx, calls } = createHarness({ noEvidence: true });
  assert.equal(await createEvidenceProvenanceSnapshot(tx, { evidence_id: EVIDENCE_ID }), null);
  assert.equal(calls.length, 1);
});

test("POST /api/v1/evidence-provenance-snapshots creates an immutable owner-scoped snapshot", async () => {
  const { app, calls } = createHarness();
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/evidence-provenance-snapshots",
      headers: { authorization: "Bearer test-token" },
      payload: { evidence_id: EVIDENCE_ID }
    });
    assert.equal(response.statusCode, 201, response.body);
    assert.equal(response.json().item.id, SNAPSHOT_ID);
    assert.equal(response.json().item.snapshot_hash, "sha256:fixture");
    assert.deepEqual(calls[0]?.values, [EVIDENCE_ID, USER_ID]);
    assert.deepEqual(calls[1]?.values, [USER_ID, EVIDENCE_ID]);
  } finally {
    await app.close();
  }
});

test("POST /api/v1/evidence-provenance-snapshots ignores caller-supplied owner and snapshot fields", async () => {
  const { app, calls } = createHarness();
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/evidence-provenance-snapshots",
      headers: { authorization: "Bearer test-token" },
      payload: {
        evidence_id: EVIDENCE_ID,
        user_id: "88888888-8888-4888-8888-888888888888",
        source_id: "99999999-9999-4999-8999-999999999999",
        source_title: "Forged source",
        source_metadata: { forged: true },
        snapshot_hash: "forged"
      }
    });
    assert.equal(response.statusCode, 201, response.body);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0]?.values, [EVIDENCE_ID, USER_ID]);
    assert.deepEqual(calls[1]?.values, [USER_ID, EVIDENCE_ID]);
  } finally {
    await app.close();
  }
});

test("POST /api/v1/evidence-provenance-snapshots requires authentication", async () => {
  const { app, calls } = createHarness();
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/evidence-provenance-snapshots",
      payload: { evidence_id: EVIDENCE_ID }
    });
    assert.equal(response.statusCode, 401);
    assert.equal(calls.length, 0);
  } finally {
    await app.close();
  }
});

test("POST /api/v1/evidence-provenance-snapshots maps missing evidence, FK conflict and DB failure", async () => {
  const missing = createHarness({ noEvidence: true });
  const missingResponse = await missing.app.inject({
    method: "POST",
    url: "/api/v1/evidence-provenance-snapshots",
    headers: { authorization: "Bearer test-token" },
    payload: { evidence_id: EVIDENCE_ID }
  });
  assert.equal(missingResponse.statusCode, 409);
  await missing.app.close();

  const conflict = createHarness({ failCode: "23503" });
  const conflictResponse = await conflict.app.inject({
    method: "POST",
    url: "/api/v1/evidence-provenance-snapshots",
    headers: { authorization: "Bearer test-token" },
    payload: { evidence_id: EVIDENCE_ID }
  });
  assert.equal(conflictResponse.statusCode, 409);
  await conflict.app.close();

  const unavailable = createHarness({ fail: true });
  const unavailableResponse = await unavailable.app.inject({
    method: "POST",
    url: "/api/v1/evidence-provenance-snapshots",
    headers: { authorization: "Bearer test-token" },
    payload: { evidence_id: EVIDENCE_ID }
  });
  assert.equal(unavailableResponse.statusCode, 503);
  await unavailable.app.close();
});

test("POST /api/v1/evidence-provenance-snapshots rejects invalid request schema", async () => {
  const { app, calls } = createHarness();
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/evidence-provenance-snapshots",
      headers: { authorization: "Bearer test-token" },
      payload: { evidence_id: "bad" }
    });
    assert.equal(response.statusCode, 400);
    assert.equal(calls.length, 0);
  } finally {
    await app.close();
  }
});
