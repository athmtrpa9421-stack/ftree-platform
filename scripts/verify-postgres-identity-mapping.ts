import assert from "node:assert/strict";
import { Pool } from "pg";
import { resolveFtreeUserId } from "../src/cloudflare/identity-mapping.js";

const required = ["FTREE_TEST_DATABASE_URL", "FTREE_TEST_ADMIN_DATABASE_URL"] as const;
for (const key of required) {
  if (!process.env[key]) throw new Error(`${key} is required; use only the disposable FTREE test cluster`);
}

const app = new Pool({ connectionString: process.env.FTREE_TEST_DATABASE_URL, max: 1 });
const admin = new Pool({ connectionString: process.env.FTREE_TEST_ADMIN_DATABASE_URL, max: 1 });
const issuer = "https://team.example.cloudflareaccess.com";

try {
  const target = await admin.query<{ database: string; address: string | null; port: number | null }>(
    "SELECT current_database() AS database, inet_server_addr()::text AS address, inet_server_port() AS port"
  );
  const server = target.rows[0];
  if (server?.database !== "ftree_sandbox_it" || server.address !== "127.0.0.1/32" || server.port !== 55439) {
    throw new Error("Refusing integration test: expected ftree_sandbox_it on 127.0.0.1:55439");
  }

  const active = await resolveFtreeUserId(app, {
    provider: "cloudflare_access", issuer, subject: "external-subject-123"
  });
  assert.equal(active, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  console.log("PASS: active external identity resolves to existing FTREE auth.users UUID");

  const github = await resolveFtreeUserId(app, { provider: "github", issuer: "https://github.com", subject: "1234567" });
  assert.equal(github, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  console.log("PASS: GitHub numeric account ID resolves only through explicit provider mapping");

  const disabled = await resolveFtreeUserId(app, {
    provider: "cloudflare_access", issuer, subject: "disabled-subject-456"
  });
  assert.equal(disabled, null);
  console.log("PASS: disabled mapping returns null");

  const unknown = await resolveFtreeUserId(app, {
    provider: "cloudflare_access", issuer, subject: "unknown-subject"
  });
  assert.equal(unknown, null);
  console.log("PASS: unknown mapping returns null");

  const privileges = await admin.query(
    "SELECT has_schema_privilege('ftree_app_login','ftree_private','USAGE') AS app_schema_usage, has_table_privilege('ftree_app_login','ftree_private.external_identities','SELECT') AS app_table_select, has_table_privilege('ftree_app_login','ftree_private.external_identities','INSERT') AS app_table_insert, has_function_privilege('ftree_app_login','ftree_private.resolve_external_identity(text,text,text)','EXECUTE') AS app_function_execute, has_function_privilege('anon','ftree_private.resolve_external_identity(text,text,text)','EXECUTE') AS anon_execute, has_function_privilege('authenticated','ftree_private.resolve_external_identity(text,text,text)','EXECUTE') AS authenticated_execute, has_function_privilege('service_role','ftree_private.resolve_external_identity(text,text,text)','EXECUTE') AS service_execute"
  );
  assert.deepEqual(privileges.rows[0], {
    app_schema_usage: true,
    app_table_select: false,
    app_table_insert: false,
    app_function_execute: true,
    anon_execute: false,
    authenticated_execute: false,
    service_execute: false
  });
  console.log("PASS: app login has resolver EXECUTE only; no direct mapping-table SELECT");

  await assert.rejects(app.query("SELECT * FROM ftree_private.external_identities"), (error: unknown) =>
    typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: unknown }).code === "42501"
  );
  console.log("PASS: direct app login table SELECT denied");

  await assert.rejects(
    app.query(
      "INSERT INTO ftree_private.external_identities(provider,issuer,subject,user_id) VALUES ('cloudflare_access',$1,'direct-insert','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')",
      [issuer]
    ),
    (error: unknown) => typeof error === "object" && error !== null && "code" in error &&
      (error as { code?: unknown }).code === "42501"
  );
  console.log("PASS: direct app login table INSERT denied");

  const owner = await admin.query(
    "SELECT r.rolname,r.rolcanlogin,r.rolsuper,r.rolbypassrls,r.rolinherit,p.prosecdef FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner WHERE p.oid='ftree_private.resolve_external_identity(text,text,text)'::regprocedure"
  );
  assert.deepEqual(owner.rows[0], {
    rolname: "ftree_identity_lookup_owner",
    rolcanlogin: false,
    rolsuper: false,
    rolbypassrls: false,
    rolinherit: false,
    prosecdef: true
  });
  console.log("PASS: SECURITY DEFINER owner is restricted NOLOGIN/NOSUPERUSER/NOINHERIT/NOBYPASSRLS");

  console.log("IDENTITY_MAPPING_POSTGRES_INTEGRATION: 8/8 PASS");
} finally {
  await Promise.all([app.end(), admin.end()]);
}
