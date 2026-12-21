import assert from "node:assert/strict";
import test from "node:test";
import type { QueryResult, QueryResultRow } from "pg";
import type { UserTransaction } from "../src/db/tenant.js";
import type { UserTransactionRunner } from "../src/routes/resources.js";
import { createExperimentRun, type CreateExperimentRunInput, type ExperimentRunRecord } from "../src/domain/experiment-runs.js";
import { InputValidationError } from "../src/domain/errors.js";
import { buildApp } from "../src/app.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const EXPERIMENT_ID = "22222222-2222-4222-8222-222222222222";
const RUN_ID = "33333333-3333-4333-8333-333333333333";

function createTx(options: { fail?: boolean; failCode?: string } = {}) {
  const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
  const tx: UserTransaction = {
    userId: USER_ID,
    async query<R extends QueryResultRow = QueryResultRow>(sql: string, values?: readonly unknown[]): Promise<QueryResult<R>> {
      calls.push({ sql, values });
      if (options.failCode) throw Object.assign(new Error("database constraint"), { code: options.failCode });
      if (options.fail) throw new Error("database offline");
      const row: ExperimentRunRecord = {
        id: RUN_ID, experiment_id: EXPERIMENT_ID, run_number: 2,
        started_at: "2026-12-20T00:00:00.000Z", ended_at: null,
        environment: { os: "linux" }, result_summary: "Observed result",
        outcome: "pending", artifact_metadata: {}, created_at: "2026-12-20T00:00:00.000Z"
      };
      return { rows: [row] as unknown as R[], command: "INSERT", rowCount: 1, oid: 0, fields: [] };
    }
  };
  return { tx, calls };
}

function createHarness(options: { fail?: boolean; failCode?: string } = {}) {
  const fake = createTx(options);
  const runner: UserTransactionRunner = async (_request, work) => work(fake.tx);
  const app = buildApp({ logger: false, authVerifier: async () => ({ id: USER_ID, issuer: "https://issuer.example", audience: "ftree-test" }), resourceTransaction: runner });
  return { app, calls: fake.calls };
}

const auth = { authorization: "Bearer test-token" };
const payload: CreateExperimentRunInput = {
  experiment_id: EXPERIMENT_ID, run_number: 2,
  started_at: "2026-12-20T06:30:00+06:30",
  environment: { os: "linux" }, result_summary: " Observed result ", outcome: "pending",
  artifact_metadata: { log: "run-2.log" }
};

test("createExperimentRun derives owner and normalizes run fields", async () => {
  const fake = createTx();
  const item = await createExperimentRun(fake.tx, payload);
  assert.equal(item.id, RUN_ID);
  assert.match(fake.calls[0]?.sql ?? "", /INSERT INTO public\.experiment_runs/);
  assert.deepEqual(fake.calls[0]?.values, [USER_ID, EXPERIMENT_ID, 2, "2026-12-20T00:00:00.000Z", null, '{"os":"linux"}', "Observed result", "pending", '{"log":"run-2.log"}']);
});

test("createExperimentRun rejects invalid UUID, run number, outcome and date order before SQL", async () => {
  const fake = createTx();
  await assert.rejects(createExperimentRun(fake.tx, { ...payload, experiment_id: "bad" }), InputValidationError);
  await assert.rejects(createExperimentRun(fake.tx, { ...payload, run_number: 0 }), InputValidationError);
  await assert.rejects(createExperimentRun(fake.tx, { ...payload, outcome: "unknown" as never }), InputValidationError);
  await assert.rejects(createExperimentRun(fake.tx, { ...payload, started_at: "2026-12-21T00:00:00Z", ended_at: "2026-12-20T00:00:00Z" }), InputValidationError);
  assert.equal(fake.calls.length, 0);
});

test("createExperimentRun accepts only JSON objects within the size limit", async () => {
  const fake = createTx();
  await assert.rejects(createExperimentRun(fake.tx, { ...payload, environment: ["not", "object"] as never }), InputValidationError);
  await assert.rejects(createExperimentRun(fake.tx, { ...payload, artifact_metadata: { data: "x".repeat(17_000) } }), InputValidationError);
  assert.equal(fake.calls.length, 0);
});

test("POST /api/v1/experiment-runs creates an owner-scoped run", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({ method: "POST", url: "/api/v1/experiment-runs", headers: auth, payload });
  assert.equal(response.statusCode, 201);
  assert.equal(response.json().item.id, RUN_ID);
  assert.equal(calls[0]?.values?.[0], USER_ID);
  assert.equal(calls[0]?.values?.[1], EXPERIMENT_ID);
  await app.close();
});

test("POST /api/v1/experiment-runs ignores caller-supplied user_id and uses verified owner", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({ method: "POST", url: "/api/v1/experiment-runs", headers: auth, payload: { ...payload, user_id: "44444444-4444-4444-8444-444444444444" } });
  assert.equal(response.statusCode, 201);
  assert.equal(calls[0]?.values?.[0], USER_ID);
  assert.notEqual(calls[0]?.values?.[0], "44444444-4444-4444-8444-444444444444");
  await app.close();
});

test("POST /api/v1/experiment-runs requires authentication", async () => {
  const { app, calls } = createHarness();
  const response = await app.inject({ method: "POST", url: "/api/v1/experiment-runs", payload });
  assert.equal(response.statusCode, 401);
  assert.equal(calls.length, 0);
  await app.close();
});

test("POST /api/v1/experiment-runs maps missing parent and duplicate run number to 409", async () => {
  const missing = createHarness({ failCode: "23503" });
  const response = await missing.app.inject({ method: "POST", url: "/api/v1/experiment-runs", headers: auth, payload });
  assert.equal(response.statusCode, 409);
  assert.deepEqual(response.json(), { error: "experiment_not_found" });
  await missing.app.close();
  const duplicate = createHarness({ failCode: "23505" });
  const duplicateResponse = await duplicate.app.inject({ method: "POST", url: "/api/v1/experiment-runs", headers: auth, payload });
  assert.equal(duplicateResponse.statusCode, 409);
  assert.deepEqual(duplicateResponse.json(), { error: "experiment_run_number_conflict" });
  await duplicate.app.close();
});

test("POST /api/v1/experiment-runs fails closed when database is unavailable", async () => {
  const { app } = createHarness({ fail: true });
  const response = await app.inject({ method: "POST", url: "/api/v1/experiment-runs", headers: auth, payload });
  assert.equal(response.statusCode, 503);
  await app.close();
});
