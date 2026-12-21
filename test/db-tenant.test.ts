import assert from "node:assert/strict";
import test from "node:test";
import { withUserTransaction, type TransactionPool } from "../src/db/tenant.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";

function fakePool(options: {
  failAt?: string;
  identity?: string;
  bypassRls?: boolean;
  loginSuperuser?: boolean;
  loginBypassRls?: boolean;
  loginInherit?: boolean;
} = {}) {
  const calls: Array<{ sql: string; values?: unknown[] }> = [];
  let released = false;
  const client = {
    async query(sql: string, values?: unknown[]) {
      calls.push({ sql, values });
      if (options.failAt === sql) throw new Error("simulated database failure");
      if (sql.startsWith("SELECT current_user AS role")) {
        return {
          rows: [{
            role: "authenticated",
            login_role: "ftree_app_login",
            rolsuper: false,
            rolbypassrls: options.bypassRls ?? false,
            login_rolsuper: options.loginSuperuser ?? false,
            login_rolbypassrls: options.loginBypassRls ?? false,
            login_rolinherit: options.loginInherit ?? false
          }],
          rowCount: 1
        };
      }
      if (sql.startsWith("SELECT auth.uid()")) {
        return { rows: [{ user_id: options.identity ?? USER_ID }], rowCount: 1 };
      }
      if (sql === "SELECT 42 AS answer") {
        return { rows: [{ answer: 42 }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    release() { released = true; }
  };
  return {
    calls,
    get released() { return released; },
    async connect() { return client; }
  };
}

test("rejects invalid user IDs before acquiring a connection", async () => {
  const pool = fakePool();
  await assert.rejects(
    () => withUserTransaction(pool as unknown as TransactionPool, "not-a-uuid", async () => "unused"),
    /valid authenticated user UUID/
  );
  assert.equal(pool.calls.length, 0);
});

test("sets authenticated role and transaction-local user context before queries", async () => {
  const pool = fakePool();
  const result = await withUserTransaction(pool as unknown as TransactionPool, USER_ID, async (tx) => {
    const query = await tx.query<{ answer: number }>("SELECT 42 AS answer");
    return query.rows[0]?.answer;
  });

  assert.equal(result, 42);
  assert.deepEqual(pool.calls.map((call) => call.sql), [
    "BEGIN",
    "SET LOCAL ROLE authenticated",
    "SELECT current_user AS role, session_user AS login_role, active_role.rolsuper, active_role.rolbypassrls, login_role.rolsuper AS login_rolsuper, login_role.rolbypassrls AS login_rolbypassrls, login_role.rolinherit AS login_rolinherit FROM pg_roles AS active_role JOIN pg_roles AS login_role ON login_role.rolname = session_user WHERE active_role.rolname = current_user",
    "SELECT set_config('request.jwt.claim.sub', $1, true)",
    "SELECT auth.uid()::text AS user_id",
    "SELECT 42 AS answer",
    "COMMIT"
  ]);
  assert.deepEqual(pool.calls[3]?.values, [USER_ID]);
  assert.equal(pool.released, true);
});

test("rolls back when the verified database identity does not match", async () => {
  const pool = fakePool({ identity: "22222222-2222-4222-8222-222222222222" });
  await assert.rejects(
    () => withUserTransaction(pool as unknown as TransactionPool, USER_ID, async () => "must not run"),
    /user context verification failed/
  );
  assert.equal(pool.calls.at(-1)?.sql, "ROLLBACK");
  assert.equal(pool.released, true);
});

test("rolls back application errors and always releases the client", async () => {
  const pool = fakePool();
  await assert.rejects(
    () => withUserTransaction(pool as unknown as TransactionPool, USER_ID, async () => { throw new Error("business failure"); }),
    /business failure/
  );
  assert.equal(pool.calls.at(-1)?.sql, "ROLLBACK");
  assert.equal(pool.released, true);
});

test("refuses an active role that bypasses row-level security", async () => {
  const pool = fakePool({ bypassRls: true });
  await assert.rejects(
    () => withUserTransaction(pool as unknown as TransactionPool, USER_ID, async () => "must not run"),
    /non-superuser and non-BYPASSRLS/
  );
  assert.equal(pool.calls.at(-1)?.sql, "ROLLBACK");
  assert.equal(pool.released, true);
});

test("refuses a superuser application login even when SET ROLE succeeds", async () => {
  const pool = fakePool({ loginSuperuser: true });
  await assert.rejects(
    () => withUserTransaction(pool as unknown as TransactionPool, USER_ID, async () => "must not run"),
    /non-superuser and non-BYPASSRLS/
  );
  assert.equal(pool.calls.at(-1)?.sql, "ROLLBACK");
  assert.equal(pool.released, true);
});

test("refuses an application login role with BYPASSRLS", async () => {
  const pool = fakePool({ loginBypassRls: true });
  await assert.rejects(
    () => withUserTransaction(pool as unknown as TransactionPool, USER_ID, async () => "must not run"),
    /non-superuser and non-BYPASSRLS/
  );
  assert.equal(pool.calls.at(-1)?.sql, "ROLLBACK");
  assert.equal(pool.released, true);
});

test("refuses an application login role that inherits other role privileges", async () => {
  const pool = fakePool({ loginInherit: true });
  await assert.rejects(
    () => withUserTransaction(pool as unknown as TransactionPool, USER_ID, async () => "must not run"),
    /login role must be NOINHERIT/
  );
  assert.equal(pool.calls.at(-1)?.sql, "ROLLBACK");
  assert.equal(pool.released, true);
});
