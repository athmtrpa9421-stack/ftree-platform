import assert from "node:assert/strict";
import test from "node:test";
import type { QueryResult, QueryResultRow } from "pg";
import type { UserTransaction } from "../src/db/tenant.js";
import type { UserTransactionRunner } from "../src/routes/resources.js";
import { createDecisionEvent, type DecisionEventRecord } from "../src/domain/decision-events.js";
import { InputValidationError } from "../src/domain/errors.js";
import { buildApp } from "../src/app.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const DECISION_ID = "22222222-2222-4222-8222-222222222222";
const EVENT_ID = "33333333-3333-4333-8333-333333333333";
const payload = { decision_id: DECISION_ID, event_type: "reviewed", payload: { result: "accepted" } };
const event: DecisionEventRecord = {
  id: EVENT_ID, decision_id: DECISION_ID, event_type: "reviewed", payload: { result: "accepted" },
  recorded_at: "2026-12-20T00:00:00.000Z", actor_id: USER_ID
};
function qr<R extends QueryResultRow>(rows: R[], command = "SELECT"): QueryResult<R> {
  return { rows, command, rowCount: rows.length, oid: 0, fields: [] } as unknown as QueryResult<R>;
}
function harness(options: { failCode?: string; fail?: boolean } = {}) {
  const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
  const tx: UserTransaction = {
    userId: USER_ID,
    async query<R extends QueryResultRow = QueryResultRow>(sql: string, values?: readonly unknown[]): Promise<QueryResult<R>> {
      calls.push({ sql, values });
      if (options.failCode) throw Object.assign(new Error("db function"), { code: options.failCode });
      if (options.fail) throw new Error("offline");
      if (sql.includes("ftree_record_decision_event_v1")) return qr([{ event_id: EVENT_ID } as unknown as R]);
      if (sql.includes("FROM public.decision_events")) return qr([event as unknown as R]);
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

test("createDecisionEvent calls historical function and server-derived actor is read back", async () => {
  const { tx, calls } = harness();
  const item = await createDecisionEvent(tx, payload);
  assert.equal(item?.id, EVENT_ID);
  assert.equal(item?.actor_id, USER_ID);
  assert.match(calls[0]?.sql ?? "", /ftree_record_decision_event_v1/);
  assert.deepEqual(calls[0]?.values, [DECISION_ID, "reviewed", JSON.stringify({ result: "accepted" })]);
  assert.deepEqual(calls[1]?.values, [EVENT_ID, USER_ID]);
});

test("createDecisionEvent rejects invalid UUID, event type and payload before SQL", async () => {
  const { tx, calls } = harness();
  await assert.rejects(createDecisionEvent(tx, { ...payload, decision_id: "bad" }), InputValidationError);
  await assert.rejects(createDecisionEvent(tx, { ...payload, event_type: " " }), InputValidationError);
  await assert.rejects(createDecisionEvent(tx, { ...payload, payload: [] as unknown as Record<string, unknown> }), InputValidationError);
  await assert.rejects(createDecisionEvent(tx, { ...payload, payload: { value: "x".repeat(17 * 1024) } }), InputValidationError);
  assert.equal(calls.length, 0);
});

test("POST /api/v1/decision-events creates a tenant-owned event with server actor", async () => {
  const { app, calls } = harness();
  try {
    const response = await app.inject({ method: "POST", url: "/api/v1/decision-events", headers: { authorization: "Bearer test-token" }, payload });
    assert.equal(response.statusCode, 201, response.body);
    assert.equal(response.json().item.actor_id, USER_ID);
    assert.deepEqual(calls[0]?.values, [DECISION_ID, "reviewed", JSON.stringify({ result: "accepted" })]);
  } finally { await app.close(); }
});

test("POST /api/v1/decision-events requires authentication and rejects caller actor/owner", async () => {
  const unauth = harness();
  const a = await unauth.app.inject({ method: "POST", url: "/api/v1/decision-events", payload });
  assert.equal(a.statusCode, 401); assert.equal(unauth.calls.length, 0); await unauth.app.close();

  const forged = harness();
  const b = await forged.app.inject({ method: "POST", url: "/api/v1/decision-events", headers: { authorization: "Bearer test-token" }, payload: { ...payload, user_id: "88888888-8888-4888-8888-888888888888", actor_id: "99999999-9999-4999-8999-999999999999" } });
  assert.equal(b.statusCode, 201);
  assert.deepEqual(forged.calls[0]?.values, [DECISION_ID, "reviewed", JSON.stringify({ result: "accepted" })]);
  await forged.app.close();
});

test("POST /api/v1/decision-events maps missing decision and database outage", async () => {
  const missing = harness({ failCode: "23503" });
  const a = await missing.app.inject({ method: "POST", url: "/api/v1/decision-events", headers: { authorization: "Bearer test-token" }, payload });
  assert.equal(a.statusCode, 409); await missing.app.close();

  const offline = harness({ fail: true });
  const b = await offline.app.inject({ method: "POST", url: "/api/v1/decision-events", headers: { authorization: "Bearer test-token" }, payload });
  assert.equal(b.statusCode, 503); await offline.app.close();
});
