import assert from "node:assert/strict";
import test from "node:test";
import type { QueryResult, QueryResultRow } from "pg";
import type { UserTransaction } from "../src/db/tenant.js";
import type { UserTransactionRunner } from "../src/routes/resources.js";
import {
  createResearchSource,
  type ResearchSourceRecord
} from "../src/domain/research-sources.js";
import { InputValidationError } from "../src/domain/errors.js";
import { buildApp } from "../src/app.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const SOURCE_ID = "22222222-2222-4222-8222-222222222222";

function createTx(options: { fail?: boolean } = {}) {
  const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
  const tx: UserTransaction = {
    userId: USER_ID,
    async query<R extends QueryResultRow = QueryResultRow>(
      sql: string,
      values?: readonly unknown[]
    ): Promise<QueryResult<R>> {
      calls.push({ sql, values });
      if (options.fail) throw new Error("database offline");
      const row: ResearchSourceRecord = {
        id: SOURCE_ID,
        source_type: "official_docs",
        title: "PostgreSQL Documentation",
        publisher: "PostgreSQL",
        source_url: "https://www.postgresql.org/docs/",
        version_label: null,
        published_at: null,
        accessed_at: "2026-12-20T00:00:00Z",
        content_hash: null,
        metadata: { section: "SQL" },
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

function createHarness(options: { fail?: boolean } = {}) {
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

test("createResearchSource uses the verified owner and stores metadata as JSON", async () => {
  const fake = createTx();
  const item = await createResearchSource(fake.tx, {
    source_type: "official_docs",
    title: " PostgreSQL Documentation ",
    publisher: " PostgreSQL ",
    source_url: "https://www.postgresql.org/docs/",
    metadata: { section: "SQL" }
  });
  assert.equal(item.id, SOURCE_ID);
  assert.match(fake.calls[0]?.sql ?? "", /INSERT INTO public\.research_sources/);
  assert.deepEqual(fake.calls[0]?.values, [
    USER_ID,
    "official_docs",
    "PostgreSQL Documentation",
    "PostgreSQL",
    "https://www.postgresql.org/docs/",
    null,
    null,
    null,
    null,
    JSON.stringify({ section: "SQL" })
  ]);
});

test("createResearchSource rejects unsupported source type and unsafe URL", async () => {
  const fake = createTx();
  await assert.rejects(
    createResearchSource(fake.tx, {
      source_type: "unsupported" as never,
      title: "Title"
    }),
    InputValidationError
  );
  await assert.rejects(
    createResearchSource(fake.tx, {
      source_type: "website",
      title: "Title",
      source_url: "javascript:alert(1)"
    }),
    InputValidationError
  );
  assert.equal(fake.calls.length, 0);
});

test("createResearchSource rejects invalid timestamps and non-object metadata", async () => {
  const fake = createTx();
  await assert.rejects(
    createResearchSource(fake.tx, {
      source_type: "paper",
      title: "Paper",
      published_at: "not-a-date"
    }),
    InputValidationError
  );
  await assert.rejects(
    createResearchSource(fake.tx, {
      source_type: "paper",
      title: "Paper",
      metadata: ["not", "an", "object"] as never
    }),
    InputValidationError
  );
  assert.equal(fake.calls.length, 0);
});

test("POST /api/v1/research-sources creates a tenant-owned source", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/research-sources",
    headers: { authorization: "Bearer test-token" },
    payload: {
      source_type: "official_docs",
      title: "PostgreSQL Documentation",
      publisher: "PostgreSQL",
      source_url: "https://www.postgresql.org/docs/",
      metadata: { section: "SQL" }
    }
  });
  assert.equal(response.statusCode, 201);
  assert.equal(response.json().item.id, SOURCE_ID);
  assert.equal(calls[0]?.values?.[0], USER_ID);
  assert.equal(calls[0]?.values?.[9], JSON.stringify({ section: "SQL" }));
  await app.close();
});

test("POST /api/v1/research-sources never uses caller-supplied user_id", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/research-sources",
    headers: { authorization: "Bearer test-token" },
    payload: {
      source_type: "website",
      title: "Example",
      user_id: "33333333-3333-4333-8333-333333333333"
    }
  });
  assert.equal(response.statusCode, 201);
  assert.equal(calls[0]?.values?.[0], USER_ID);
  await app.close();
});

test("POST /api/v1/research-sources rejects invalid source types", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/research-sources",
    headers: { authorization: "Bearer test-token" },
    payload: { source_type: "unknown", title: "Example" }
  });
  assert.equal(response.statusCode, 400);
  assert.equal(calls.length, 0);
  await app.close();
});

test("POST /api/v1/research-sources requires authentication", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/research-sources",
    payload: { source_type: "website", title: "Example" }
  });
  assert.equal(response.statusCode, 401);
  assert.equal(calls.length, 0);
  await app.close();
});

test("POST /api/v1/research-sources fails closed when database is unavailable", async () => {
  const { app } = createHarness({ fail: true });
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/research-sources",
    headers: { authorization: "Bearer test-token" },
    payload: { source_type: "website", title: "Example" }
  });
  assert.equal(response.statusCode, 503);
  await app.close();
});
