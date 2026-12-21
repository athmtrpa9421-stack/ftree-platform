import assert from "node:assert/strict";
import test from "node:test";
import type { QueryResult, QueryResultRow } from "pg";
import type { UserTransaction } from "../src/db/tenant.js";
import type { UserTransactionRunner } from "../src/routes/resources.js";
import { buildApp } from "../src/app.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const RESOURCE_ID = "22222222-2222-4222-8222-222222222222";

function createHarness() {
  const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
  const tx: UserTransaction = {
    userId: USER_ID,
    async query<R extends QueryResultRow = QueryResultRow>(
      sql: string,
      values?: readonly unknown[]
    ): Promise<QueryResult<R>> {
      calls.push({ sql, values });
      let rows: QueryResultRow[] = [];
      if (sql.includes("COUNT(*)")) {
        rows = [{ count: "3" }];
      } else if (sql.includes("graph_relationship_rules")) {
        rows = [{
          relationship_type: "supports",
          source_node_type: "claim",
          target_node_type: "evidence",
          description: "A claim is supported by evidence",
          is_active: true,
          created_at: "2026-12-20T00:00:00Z"
        }];
      } else if (sql.includes("WHERE id =")) {
        rows = [{ id: RESOURCE_ID, title: "Research source" }];
      } else {
        rows = [{ id: RESOURCE_ID, title: "Research source" }];
      }
      return {
        rows: rows as R[],
        command: "SELECT",
        rowCount: rows.length,
        oid: 0,
        fields: []
      };
    }
  };
  const runner: UserTransactionRunner = async (_request, work) => work(tx);
  const app = buildApp({
    logger: false,
    authVerifier: async () => ({
      id: USER_ID,
      issuer: "https://issuer.example",
      audience: "ftree-test"
    }),
    resourceTransaction: runner
  });
  return { app, calls };
}

const auth = { authorization: "Bearer test-token" };

test("lists allowlisted research sources with bounded pagination and total", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "GET",
    url: "/api/v1/resources/research-sources?limit=20&offset=1",
    headers: auth
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), {
    items: [{ id: RESOURCE_ID, title: "Research source" }],
    pagination: { limit: 20, offset: 1, total: 3, hasMore: true }
  });
  assert.deepEqual(calls.map((call) => call.values), [
    [USER_ID, 20, 1],
    [USER_ID]
  ]);
  await app.close();
});

test("rejects unknown resources before database access", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "GET",
    url: "/api/v1/resources/not-a-table",
    headers: auth
  });
  assert.equal(response.statusCode, 404);
  assert.deepEqual(response.json(), { error: "resource_not_found" });
  assert.equal(calls.length, 0);
  await app.close();
});

test("rejects invalid pagination without database access", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "GET",
    url: "/api/v1/resources/domains?limit=0",
    headers: auth
  });
  assert.equal(response.statusCode, 400);
  assert.deepEqual(response.json(), { error: "invalid_pagination" });
  assert.equal(calls.length, 0);
  await app.close();
});

test("finds a resource only with an explicit owner-scoped query", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "GET",
    url: `/api/v1/resources/research-sources/${RESOURCE_ID}`,
    headers: auth
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), {
    item: { id: RESOURCE_ID, title: "Research source" }
  });
  assert.match(calls[0]?.sql ?? "", /WHERE id = \$1 AND user_id = \$2/);
  assert.deepEqual(calls[0]?.values, [RESOURCE_ID, USER_ID]);
  await app.close();
});

test("rejects malformed resource UUIDs before database access", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "GET",
    url: "/api/v1/resources/research-sources/not-a-uuid",
    headers: auth
  });
  assert.equal(response.statusCode, 400);
  assert.deepEqual(response.json(), { error: "invalid_resource_id" });
  assert.equal(calls.length, 0);
  await app.close();
});

test("reads shared graph rules through the separate shared-table path", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "GET",
    url: "/api/v1/graph/relationship-rules?includeInactive=true",
    headers: auth
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().items[0].relationship_type, "supports");
  assert.match(calls[0]?.sql ?? "", /graph_relationship_rules/);
  assert.deepEqual(calls[0]?.values, [true]);
  await app.close();
});

test("requires a verified bearer token for all resource routes", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "GET",
    url: "/api/v1/resources/domains"
  });
  assert.equal(response.statusCode, 401);
  assert.equal(calls.length, 0);
  await app.close();
});
