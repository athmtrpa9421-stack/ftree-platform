import assert from "node:assert/strict";
import { Pool } from "pg";
import { withUserTransaction } from "../src/db/tenant.js";

const required = [
  "FTREE_TEST_DATABASE_URL",
  "FTREE_TEST_ADMIN_DATABASE_URL",
  "FTREE_TEST_SUPERUSER_DATABASE_URL",
  "FTREE_TEST_BYPASSRLS_DATABASE_URL",
  "FTREE_TEST_INHERIT_DATABASE_URL"
] as const;

for (const key of required) {
  if (!process.env[key]) throw new Error(`${key} is required; use only the disposable FTREE test cluster`);
}

const appPool = new Pool({ connectionString: process.env.FTREE_TEST_DATABASE_URL, max: 1 });
const adminPool = new Pool({ connectionString: process.env.FTREE_TEST_ADMIN_DATABASE_URL, max: 1 });
const superPool = new Pool({ connectionString: process.env.FTREE_TEST_SUPERUSER_DATABASE_URL, max: 1 });
const bypassPool = new Pool({ connectionString: process.env.FTREE_TEST_BYPASSRLS_DATABASE_URL, max: 1 });
const inheritPool = new Pool({ connectionString: process.env.FTREE_TEST_INHERIT_DATABASE_URL, max: 1 });

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";

try {
  const target = await adminPool.query<{ database: string; address: string | null; port: number | null }>(
    "SELECT current_database() AS database, inet_server_addr()::text AS address, inet_server_port() AS port"
  );
  const server = target.rows[0];
  if (server?.database !== "ftree_sandbox_it" || server.address !== "127.0.0.1/32" || server.port !== 55439) {
    throw new Error("Refusing integration test: expected ftree_sandbox_it on 127.0.0.1:55439");
  }

  const visible = await withUserTransaction(appPool, USER_A, async (tx) => {
    const identity = await tx.query(
      "SELECT current_user AS active_role, session_user AS login_role, auth.uid()::text AS user_id"
    );
    const rows = await tx.query("SELECT user_id::text, note FROM public.tenant_records ORDER BY note");
    return { identity: identity.rows[0], rows: rows.rows };
  });
  assert.equal(visible.identity?.active_role, "authenticated");
  assert.equal(visible.identity?.login_role, "ftree_app_login");
  assert.equal(visible.identity?.user_id, USER_A);
  assert.equal(visible.rows.length, 1);
  assert.equal(visible.rows[0]?.user_id, USER_A);
  console.log("PASS: active role, login role and auth.uid() verified");
  console.log("PASS: RLS SELECT returns only the authenticated tenant row");

  await assert.rejects(
    withUserTransaction(appPool, USER_A, (tx) => tx.query(
      "INSERT INTO public.tenant_records(id,user_id,note) VALUES ($1,$2,$3)",
      ["cccccccc-cccc-4ccc-8ccc-cccccccccccc", USER_B, "spoofed tenant B insert"]
    )),
    (error: unknown) => typeof error === "object" && error !== null && "code" in error &&
      (error as { code?: unknown }).code === "42501"
  );
  console.log("PASS: RLS WITH CHECK blocks cross-tenant insert (SQLSTATE 42501)");

  await assert.rejects(
    withUserTransaction(appPool, USER_A, async (tx) => {
      await tx.query(
        "INSERT INTO public.tenant_records(id,user_id,note) VALUES ($1,$2,$3)",
        ["dddddddd-dddd-4ddd-8ddd-dddddddddddd", USER_A, "must rollback"]
      );
      throw new Error("forced rollback verification");
    }),
    /forced rollback verification/
  );
  const rollback = await adminPool.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM public.tenant_records WHERE note = 'must rollback'"
  );
  assert.equal(rollback.rows[0]?.count, 0);
  console.log("PASS: application error rolls back an uncommitted insert");

  await assert.rejects(withUserTransaction(superPool, USER_A, async () => "must not run"), /non-superuser and non-BYPASSRLS/);
  console.log("PASS: superuser login role rejected");
  await assert.rejects(withUserTransaction(bypassPool, USER_A, async () => "must not run"), /non-superuser and non-BYPASSRLS/);
  console.log("PASS: BYPASSRLS login role rejected");
  await assert.rejects(withUserTransaction(inheritPool, USER_A, async () => "must not run"), /login role must be NOINHERIT/);
  console.log("PASS: INHERIT login role rejected");

  await assert.rejects(
    withUserTransaction(appPool, USER_A, async (tx) => {
      await tx.query("RESET ROLE");
      return tx.query("SELECT * FROM public.tenant_records");
    }),
    (error: unknown) => typeof error === "object" && error !== null && "code" in error &&
      (error as { code?: unknown }).code === "42501"
  );
  console.log("PASS: RESET ROLE cannot regain table privileges from the NOINHERIT login");
  console.log("POSTGRES_RLS_INTEGRATION: 7/7 PASS");
} finally {
  await Promise.all([appPool.end(), adminPool.end(), superPool.end(), bypassPool.end(), inheritPool.end()]);
}
