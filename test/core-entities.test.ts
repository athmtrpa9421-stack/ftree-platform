import assert from "node:assert/strict";
import test from "node:test";
import type { QueryResult, QueryResultRow } from "pg";
import type { UserTransaction } from "../src/db/tenant.js";
import type { UserTransactionRunner } from "../src/routes/resources.js";
import {
  createArchitectureDecision,
  createExperiment,
  createTechnicalClaim
} from "../src/domain/core-entities.js";
import { InputValidationError } from "../src/domain/errors.js";
import { buildApp } from "../src/app.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const PARENT_ID = "22222222-2222-4222-8222-222222222222";
const ROW_ID = "33333333-3333-4333-8333-333333333333";

function createTx(options: { foreignKey?: boolean; fail?: boolean } = {}) {
  const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
  const tx: UserTransaction = {
    userId: USER_ID,
    async query<R extends QueryResultRow = QueryResultRow>(
      sql: string,
      values?: readonly unknown[]
    ): Promise<QueryResult<R>> {
      calls.push({ sql, values });
      if (options.foreignKey) throw Object.assign(new Error("missing parent"), { code: "23503" });
      if (options.fail) throw new Error("database offline");
      return {
        rows: [{ id: ROW_ID, status: "planned", claim_status: "proposed" }] as unknown as R[],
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

const auth = { authorization: "Bearer test-token" };

test("createTechnicalClaim derives owner and defaults to proposed", async () => {
  const fake = createTx();
  await createTechnicalClaim(fake.tx, { technology_id: PARENT_ID, statement: "Claim statement" });
  assert.match(fake.calls[0]?.sql ?? "", /INSERT INTO public\.technical_claims/);
  assert.deepEqual(fake.calls[0]?.values, [USER_ID, PARENT_ID, "Claim statement", "proposed", null]);
});

test("createTechnicalClaim rejects invalid technology UUID and claim status", async () => {
  const fake = createTx();
  await assert.rejects(
    createTechnicalClaim(fake.tx, { technology_id: "bad", statement: "Claim" }),
    InputValidationError
  );
  await assert.rejects(
    createTechnicalClaim(fake.tx, { statement: "Claim", claim_status: "unknown" as never }),
    InputValidationError
  );
  assert.equal(fake.calls.length, 0);
});

test("createArchitectureDecision preserves required context and defaults to proposed", async () => {
  const fake = createTx();
  await createArchitectureDecision(fake.tx, {
    title: "Choose a graph model",
    context: "The project needs a graph model",
    decision: "Use a property graph",
    supersedes_decision_id: PARENT_ID
  });
  assert.match(fake.calls[0]?.sql ?? "", /INSERT INTO public\.architecture_decisions/);
  assert.deepEqual(fake.calls[0]?.values, [
    USER_ID,
    "Choose a graph model",
    "proposed",
    "The project needs a graph model",
    "Use a property graph",
    null,
    null,
    PARENT_ID
  ]);
});

test("createArchitectureDecision rejects invalid status and timestamp", async () => {
  const fake = createTx();
  await assert.rejects(
    createArchitectureDecision(fake.tx, {
      title: "Decision",
      context: "Context",
      decision: "Decision",
      status: "unknown" as never
    }),
    InputValidationError
  );
  await assert.rejects(
    createArchitectureDecision(fake.tx, {
      title: "Decision",
      context: "Context",
      decision: "Decision",
      decided_at: "not-a-date"
    }),
    InputValidationError
  );
  assert.equal(fake.calls.length, 0);
});

test("createExperiment derives owner and defaults to planned", async () => {
  const fake = createTx();
  await createExperiment(fake.tx, {
    technology_id: PARENT_ID,
    title: "Benchmark experiment",
    hypothesis: "The optimized method is faster"
  });
  assert.match(fake.calls[0]?.sql ?? "", /INSERT INTO public\.experiments/);
  assert.deepEqual(fake.calls[0]?.values, [
    USER_ID,
    PARENT_ID,
    "Benchmark experiment",
    "The optimized method is faster",
    null,
    null,
    "planned"
  ]);
});

test("createExperiment rejects invalid status and technology UUID", async () => {
  const fake = createTx();
  await assert.rejects(
    createExperiment(fake.tx, { title: "Experiment", status: "unknown" as never }),
    InputValidationError
  );
  await assert.rejects(
    createExperiment(fake.tx, { title: "Experiment", technology_id: "bad" }),
    InputValidationError
  );
  assert.equal(fake.calls.length, 0);
});

test("POST /api/v1/technical-claims creates an owner-scoped claim", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/technical-claims",
    headers: auth,
    payload: { technology_id: PARENT_ID, statement: "Claim statement" }
  });
  assert.equal(response.statusCode, 201);
  assert.equal(calls[0]?.values?.[0], USER_ID);
  await app.close();
});

test("POST /api/v1/technical-claims rejects invalid status and never trusts user_id", async () => {
  const { app, calls } = createHarness();
  const invalid = await app.inject({
    method: "POST",
    url: "/api/v1/technical-claims",
    headers: auth,
    payload: { statement: "Claim", claim_status: "unknown" }
  });
  assert.equal(invalid.statusCode, 400);
  const valid = await app.inject({
    method: "POST",
    url: "/api/v1/technical-claims",
    headers: auth,
    payload: { statement: "Claim", user_id: "44444444-4444-4444-8444-444444444444" }
  });
  assert.equal(valid.statusCode, 201);
  assert.equal(calls[0]?.values?.[0], USER_ID);
  await app.close();
});

test("POST /api/v1/architecture-decisions creates a structured decision", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/architecture-decisions",
    headers: auth,
    payload: {
      title: "Choose a graph model",
      context: "The project needs a graph model",
      decision: "Use a property graph"
    }
  });
  assert.equal(response.statusCode, 201);
  assert.equal(calls[0]?.values?.[0], USER_ID);
  assert.equal(calls[0]?.values?.[2], "proposed");
  await app.close();
});

test("POST /api/v1/architecture-decisions maps missing superseded row to 409", async () => {
  const { app } = createHarness({ foreignKey: true });
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/architecture-decisions",
    headers: auth,
    payload: {
      title: "New decision",
      context: "Context",
      decision: "Decision",
      supersedes_decision_id: PARENT_ID
    }
  });
  assert.equal(response.statusCode, 409);
  await app.close();
});

test("POST /api/v1/experiments creates a planned experiment", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/experiments",
    headers: auth,
    payload: { technology_id: PARENT_ID, title: "Benchmark experiment" }
  });
  assert.equal(response.statusCode, 201);
  assert.equal(calls[0]?.values?.[0], USER_ID);
  assert.equal(calls[0]?.values?.[6], "planned");
  await app.close();
});

test("POST /api/v1/experiments requires authentication", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/experiments",
    payload: { title: "Experiment" }
  });
  assert.equal(response.statusCode, 401);
  assert.equal(calls.length, 0);
  await app.close();
});
