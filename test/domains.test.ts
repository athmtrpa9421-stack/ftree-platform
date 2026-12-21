import assert from "node:assert/strict";
import test from "node:test";
import type { QueryResult, QueryResultRow } from "pg";
import type { UserTransaction } from "../src/db/tenant.js";
import type { UserTransactionRunner } from "../src/routes/resources.js";
import { createDomain } from "../src/domain/domains.js";
import { InputValidationError } from "../src/domain/errors.js";
import { buildApp } from "../src/app.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const DOMAIN_ID = "22222222-2222-4222-8222-222222222222";

function createTx(options: { unique?: boolean; fail?: boolean } = {}) {
  const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
  const tx: UserTransaction = {
    userId: USER_ID,
    async query<R extends QueryResultRow = QueryResultRow>(
      sql: string,
      values?: readonly unknown[]
    ): Promise<QueryResult<R>> {
      calls.push({ sql, values });
      if (options.unique) throw Object.assign(new Error("duplicate"), { code: "23505" });
      if (options.fail) throw new Error("database offline");
      return {
        rows: [{
          id: DOMAIN_ID,
          slug: "ai-research",
          name: "AI Research",
          description: "Research domain",
          created_at: "2026-12-20T00:00:00Z"
        }] as unknown as R[],
        command: "INSERT",
        rowCount: 1,
        oid: 0,
        fields: []
      };
    }
  };
  return { tx, calls };
}

function createHarness(options: { unique?: boolean; fail?: boolean } = {}) {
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

test("createDomain derives user_id from the verified transaction and normalizes text", async () => {
  const fake = createTx();
  const item = await createDomain(fake.tx, {
    slug: " ai-research ",
    name: " AI Research ",
    description: " Research domain "
  });
  assert.equal(item.id, DOMAIN_ID);
  assert.match(fake.calls[0]?.sql ?? "", /INSERT INTO public\.domains/);
  assert.deepEqual(fake.calls[0]?.values, [
    USER_ID,
    "ai-research",
    "AI Research",
    "Research domain"
  ]);
});

test("createDomain rejects invalid slug and blank name before SQL", async () => {
  const fake = createTx();
  await assert.rejects(
    createDomain(fake.tx, { slug: "Not Valid", name: "Name" }),
    InputValidationError
  );
  await assert.rejects(
    createDomain(fake.tx, { slug: "valid", name: "   " }),
    InputValidationError
  );
  assert.equal(fake.calls.length, 0);
});

test("POST /api/v1/domains creates an authenticated tenant domain", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/domains",
    headers: { authorization: "Bearer test-token" },
    payload: { slug: "ai-research", name: "AI Research", description: "Research domain" }
  });
  assert.equal(response.statusCode, 201);
  assert.deepEqual(response.json(), {
    item: {
      id: DOMAIN_ID,
      slug: "ai-research",
      name: "AI Research",
      description: "Research domain",
      created_at: "2026-12-20T00:00:00Z"
    }
  });
  assert.deepEqual(calls[0]?.values, [USER_ID, "ai-research", "AI Research", "Research domain"]);
  await app.close();
});

test("POST /api/v1/domains never uses caller-supplied user_id", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/domains",
    headers: { authorization: "Bearer test-token" },
    payload: {
      slug: "ai-research",
      name: "AI Research",
      user_id: "33333333-3333-4333-8333-333333333333"
    }
  });
  assert.equal(response.statusCode, 201);
  assert.equal(calls[0]?.values?.[0], USER_ID);
  assert.notEqual(calls[0]?.values?.[0], "33333333-3333-4333-8333-333333333333");
  await app.close();
});

test("POST /api/v1/domains rejects malformed slug and whitespace-only name", async () => {
  const { app, calls } = createHarness();
  const invalidSlug = await app.inject({
    method: "POST",
    url: "/api/v1/domains",
    headers: { authorization: "Bearer test-token" },
    payload: { slug: "AI Research", name: "Name" }
  });
  assert.equal(invalidSlug.statusCode, 400);
  const blankName = await app.inject({
    method: "POST",
    url: "/api/v1/domains",
    headers: { authorization: "Bearer test-token" },
    payload: { slug: "ai-research", name: "   " }
  });
  assert.equal(blankName.statusCode, 400);
  assert.equal(calls.length, 0);
  await app.close();
});

test("POST /api/v1/domains maps duplicate per-user slug to 409", async () => {
  const { app } = createHarness({ unique: true });
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/domains",
    headers: { authorization: "Bearer test-token" },
    payload: { slug: "ai-research", name: "AI Research" }
  });
  assert.equal(response.statusCode, 409);
  assert.deepEqual(response.json(), { error: "domain_slug_already_exists" });
  await app.close();
});

test("POST /api/v1/domains requires authentication", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/domains",
    payload: { slug: "ai-research", name: "AI Research" }
  });
  assert.equal(response.statusCode, 401);
  assert.equal(calls.length, 0);
  await app.close();
});

test("POST /api/v1/domains fails closed when the database transaction is unavailable", async () => {
  const { app } = createHarness({ fail: true });
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/domains",
    headers: { authorization: "Bearer test-token" },
    payload: { slug: "ai-research", name: "AI Research" }
  });
  assert.equal(response.statusCode, 503);
  assert.deepEqual(response.json(), { error: "domain_creation_unavailable" });
  await app.close();
});
