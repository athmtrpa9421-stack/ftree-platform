import assert from "node:assert/strict";
import test from "node:test";
import type { QueryResult, QueryResultRow } from "pg";
import type { UserTransaction } from "../src/db/tenant.js";
import type { UserTransactionRunner } from "../src/routes/resources.js";
import {
  createTechnology,
  type TechnologyRecord
} from "../src/domain/technologies.js";
import { InputValidationError } from "../src/domain/errors.js";
import { buildApp } from "../src/app.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const DOMAIN_ID = "22222222-2222-4222-8222-222222222222";
const TECHNOLOGY_ID = "33333333-3333-4333-8333-333333333333";

function createTx(options: { foreignKey?: boolean; fail?: boolean } = {}) {
  const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
  const tx: UserTransaction = {
    userId: USER_ID,
    async query<R extends QueryResultRow = QueryResultRow>(
      sql: string,
      values?: readonly unknown[]
    ): Promise<QueryResult<R>> {
      calls.push({ sql, values });
      if (options.foreignKey) throw Object.assign(new Error("missing domain"), { code: "23503" });
      if (options.fail) throw new Error("database offline");
      const row: TechnologyRecord = {
        id: TECHNOLOGY_ID,
        domain_id: DOMAIN_ID,
        name: "Graph Systems",
        description: "Graph research",
        lifecycle_status: "research",
        created_at: "2026-12-20T00:00:00Z"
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

function createHarness(options: { foreignKey?: boolean; fail?: boolean } = {}) {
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

test("createTechnology derives owner and uses the catalog default lifecycle state", async () => {
  const fake = createTx();
  const item = await createTechnology(fake.tx, {
    domain_id: DOMAIN_ID,
    name: " Graph Systems ",
    description: " Graph research "
  });
  assert.equal(item.id, TECHNOLOGY_ID);
  assert.deepEqual(fake.calls[0]?.values, [
    USER_ID,
    DOMAIN_ID,
    "Graph Systems",
    "Graph research",
    "research"
  ]);
});

test("createTechnology rejects invalid domain UUID and lifecycle status before SQL", async () => {
  const fake = createTx();
  await assert.rejects(
    createTechnology(fake.tx, { domain_id: "not-a-uuid", name: "Graph Systems" }),
    InputValidationError
  );
  await assert.rejects(
    createTechnology(fake.tx, {
      name: "Graph Systems",
      lifecycle_status: "unknown" as never
    }),
    InputValidationError
  );
  assert.equal(fake.calls.length, 0);
});

test("POST /api/v1/technologies creates a tenant-owned technology", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/technologies",
    headers: { authorization: "Bearer test-token" },
    payload: {
      domain_id: DOMAIN_ID,
      name: "Graph Systems",
      description: "Graph research"
    }
  });
  assert.equal(response.statusCode, 201);
  assert.equal(response.json().item.lifecycle_status, "research");
  assert.deepEqual(calls[0]?.values, [
    USER_ID,
    DOMAIN_ID,
    "Graph Systems",
    "Graph research",
    "research"
  ]);
  await app.close();
});

test("POST /api/v1/technologies never uses caller-supplied user_id", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/technologies",
    headers: { authorization: "Bearer test-token" },
    payload: {
      name: "Graph Systems",
      user_id: "44444444-4444-4444-8444-444444444444"
    }
  });
  assert.equal(response.statusCode, 201);
  assert.equal(calls[0]?.values?.[0], USER_ID);
  await app.close();
});

test("POST /api/v1/technologies maps a missing or cross-tenant domain to 409", async () => {
  const { app } = createHarness({ foreignKey: true });
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/technologies",
    headers: { authorization: "Bearer test-token" },
    payload: { domain_id: DOMAIN_ID, name: "Graph Systems" }
  });
  assert.equal(response.statusCode, 409);
  assert.deepEqual(response.json(), { error: "technology_domain_not_found" });
  await app.close();
});

test("POST /api/v1/technologies rejects unknown lifecycle values", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/technologies",
    headers: { authorization: "Bearer test-token" },
    payload: { name: "Graph Systems", lifecycle_status: "experimental" }
  });
  assert.equal(response.statusCode, 400);
  assert.equal(calls.length, 0);
  await app.close();
});

test("POST /api/v1/technologies requires authentication", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/technologies",
    payload: { name: "Graph Systems" }
  });
  assert.equal(response.statusCode, 401);
  assert.equal(calls.length, 0);
  await app.close();
});
