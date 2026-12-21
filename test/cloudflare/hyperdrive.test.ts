import assert from "node:assert/strict";
import test from "node:test";
import type { QueryResult, QueryResultRow } from "pg";
import {
  createHyperdriveTransactionPool,
  type HyperdrivePgClient
} from "../../src/cloudflare/hyperdrive.js";
import { withUserTransaction } from "../../src/db/tenant.js";

const CONNECTION_STRING = "postgres://sandbox-placeholder:placeholder@db.invalid:5432/ftree";

function fakePgClient(options: { failConnect?: boolean } = {}) {
  const calls: string[] = [];
  let connected = false;
  let ended = false;

  const client = {
    async connect() {
      calls.push("connect");
      if (options.failConnect) throw new Error("simulated connect failure");
      connected = true;
    },
    async query<R extends QueryResultRow = QueryResultRow>(
      sql: string,
      _values?: unknown[]
    ): Promise<QueryResult<R>> {
      calls.push(sql);
      assert.equal(connected, true);
      let rows: QueryResultRow[] = [];
      if (sql.startsWith("SELECT current_user AS role")) {
        rows = [{
          role: "authenticated",
          login_role: "ftree_app_login",
          rolsuper: false,
          rolbypassrls: false
        }];
      } else if (sql.startsWith("SELECT auth.uid()")) {
        rows = [{ user_id: "11111111-1111-4111-8111-111111111111" }];
      }
      return { rows: rows as R[], command: "SELECT", rowCount: rows.length, oid: 0, fields: [] };
    },
    async end() {
      calls.push("end");
      ended = true;
      connected = false;
    }
  } satisfies HyperdrivePgClient;

  return {
    client,
    calls,
    get ended() { return ended; }
  };
}

test("creates no connection until a transaction requests one, then closes the per-request client", async () => {
  const fake = fakePgClient();
  let receivedConnectionString = "";
  const pool = createHyperdriveTransactionPool(
    { connectionString: CONNECTION_STRING },
    (connectionString) => {
      receivedConnectionString = connectionString;
      return fake.client;
    }
  );

  assert.deepEqual(fake.calls, []);
  assert.equal(receivedConnectionString, "");
  const connection = await pool.connect();
  assert.equal(receivedConnectionString, CONNECTION_STRING);
  assert.deepEqual(fake.calls, ["connect"]);
  await connection.query("SELECT 1");
  await connection.release();
  await connection.release();
  assert.equal(fake.ended, true);
  assert.equal(fake.calls.filter((call) => call === "end").length, 1);
});

test("reuses the existing RLS transaction DAL over the Hyperdrive adapter", async () => {
  const fake = fakePgClient();
  const pool = createHyperdriveTransactionPool(
    { connectionString: CONNECTION_STRING },
    () => fake.client
  );
  const result = await withUserTransaction(
    pool,
    "11111111-1111-4111-8111-111111111111",
    async () => "transaction-ok"
  );

  assert.equal(result, "transaction-ok");
  assert.equal(fake.calls[0], "connect");
  assert.ok(fake.calls.includes("BEGIN"));
  assert.ok(fake.calls.includes("SET LOCAL ROLE authenticated"));
  assert.ok(fake.calls.includes("COMMIT"));
  assert.equal(fake.calls.at(-1), "end");
});

test("closes a partially opened client if connection setup fails", async () => {
  const fake = fakePgClient({ failConnect: true });
  const pool = createHyperdriveTransactionPool(
    { connectionString: CONNECTION_STRING },
    () => fake.client
  );

  await assert.rejects(() => pool.connect(), /simulated connect failure/);
  assert.equal(fake.ended, true);
  assert.equal(fake.calls.at(-1), "end");
});

test("rejects a non-PostgreSQL connection string without connecting", () => {
  assert.throws(
    () => createHyperdriveTransactionPool({ connectionString: "https://example.test" }),
    /PostgreSQL connection string/
  );
});
