import assert from "node:assert/strict";
import test from "node:test";
import type { QueryResult, QueryResultRow } from "pg";
import { buildApp } from "../src/app.js";
import type { UserTransaction } from "../src/db/tenant.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const SOURCE_ID = "22222222-2222-4222-8222-222222222222";
const TARGET_ID = "33333333-3333-4333-8333-333333333333";
const EDGE_ID = "44444444-4444-4444-8444-444444444444";

function result<R extends QueryResultRow>(rows: R[], command = "INSERT"): QueryResult<R> {
  return { rows, command, rowCount: rows.length, oid: 0, fields: [] } as unknown as QueryResult<R>;
}

function harness(options: { code?: string } = {}) {
  const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
  const tx: UserTransaction = {
    userId: USER_ID,
    async query<R extends QueryResultRow = QueryResultRow>(sql: string, values?: readonly unknown[]): Promise<QueryResult<R>> {
      calls.push({ sql, values });
      if (options.code) throw Object.assign(new Error("database failure"), { code: options.code });
      return result([{ id: EDGE_ID, user_id: USER_ID, source_node_id: SOURCE_ID, target_node_id: TARGET_ID, relationship_type: "supports" } as unknown as R]);
    }
  };
  const app = buildApp({
    logger: false,
    authVerifier: async () => ({ id: USER_ID, issuer: "https://issuer.example", audience: "ftree-test" }),
    resourceTransaction: async (_request, work) => work(tx)
  });
  return { app, calls };
}

const payload = {
  source_node_id: SOURCE_ID,
  target_node_id: TARGET_ID,
  relationship_type: "supports",
  confidence: 0.75,
  rationale: "Evidence directly supports the claim."
};

test("POST /api/v1/graph-edges ignores caller-supplied user_id and derives tenant from verified auth", async () => {
  const { app, calls } = harness();
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/graph-edges",
      headers: { authorization: "Bearer test-token" },
      payload: { ...payload, user_id: "99999999-9999-4999-8999-999999999999" }
    });
    assert.equal(response.statusCode, 201, response.body);
    assert.deepEqual(calls[0]?.values, [
      USER_ID, SOURCE_ID, TARGET_ID, "supports",
      payload.rationale, payload.confidence, null, null
    ]);
  } finally {
    await app.close();
  }
});

test("POST /api/v1/graph-edges returns created edge and derives user_id from verified auth", async () => {
  const { app, calls } = harness();
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/graph-edges",
      headers: { authorization: "Bearer test-token" },
      payload
    });
    assert.equal(response.statusCode, 201, response.body);
    assert.equal(response.json().item.id, EDGE_ID);
    assert.match(calls[0]?.sql ?? "", /INSERT INTO public\.graph_edges/);
    assert.deepEqual(calls[0]?.values, [
      USER_ID, SOURCE_ID, TARGET_ID, "supports",
      payload.rationale, payload.confidence, null, null
    ]);
    assert.doesNotMatch(calls[0]?.sql ?? "", /graph_edge_history/i);
  } finally {
    await app.close();
  }
});

test("POST /api/v1/graph-edges requires authentication", async () => {
  const { app, calls } = harness();
  try {
    const response = await app.inject({ method: "POST", url: "/api/v1/graph-edges", payload });
    assert.equal(response.statusCode, 401);
    assert.equal(calls.length, 0);
  } finally {
    await app.close();
  }
});

test("POST /api/v1/graph-edges rejects self loops before database access", async () => {
  const { app, calls } = harness();
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/graph-edges",
      headers: { authorization: "Bearer test-token" },
      payload: { ...payload, target_node_id: SOURCE_ID }
    });
    assert.equal(response.statusCode, 400);
    assert.equal(calls.length, 0);
  } finally {
    await app.close();
  }
});

test("POST /api/v1/graph-edges maps semantic rejection to 400", async () => {
  const { app } = harness({ code: "23514" });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/graph-edges",
      headers: { authorization: "Bearer test-token" },
      payload: { ...payload, relationship_type: "contradicts" }
    });
    assert.equal(response.statusCode, 400);
    assert.deepEqual(response.json(), { error: "invalid_graph_edge_relationship_or_constraints" });
  } finally {
    await app.close();
  }
});

test("POST /api/v1/graph-edges maps missing or cross-tenant nodes to 404", async () => {
  const { app } = harness({ code: "23503" });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/graph-edges",
      headers: { authorization: "Bearer test-token" },
      payload
    });
    assert.equal(response.statusCode, 404);
  } finally {
    await app.close();
  }
});

test("POST /api/v1/graph-edges rejects malformed temporal bounds", async () => {
  const { app, calls } = harness();
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/graph-edges",
      headers: { authorization: "Bearer test-token" },
      payload: { ...payload, valid_from: "not-a-date" }
    });
    assert.equal(response.statusCode, 400);
    assert.equal(calls.length, 0);
  } finally {
    await app.close();
  }
});

test("POST /api/v1/graph-edges rejects confidence outside zero to one", async () => {
  const { app, calls } = harness();
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/graph-edges",
      headers: { authorization: "Bearer test-token" },
      payload: { ...payload, confidence: 1.01 }
    });
    assert.equal(response.statusCode, 400);
    assert.equal(calls.length, 0);
  } finally {
    await app.close();
  }
});

test("POST /api/v1/graph-edges rejects an inverted validity window", async () => {
  const { app, calls } = harness();
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/graph-edges",
      headers: { authorization: "Bearer test-token" },
      payload: {
        ...payload,
        valid_from: "2026-12-20T12:00:00Z",
        valid_until: "2026-12-19T12:00:00Z"
      }
    });
    assert.equal(response.statusCode, 400);
    assert.deepEqual(response.json(), { error: "invalid_graph_edge_validity_window" });
    assert.equal(calls.length, 0);
  } finally {
    await app.close();
  }
});
