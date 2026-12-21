import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { RESOURCE_TABLES } from "../src/routes/resources.js";
import {
  AUTHENTICATED_APPEND_ONLY_TABLES,
  FTREE_TABLES,
  RESTRICTED_WRITER_TABLES,
  SHARED_READ_ONLY_TABLES,
  TENANT_TABLES
} from "../src/db/schema.js";

interface CatalogTable {
  table: string;
  rls_enabled: boolean;
  force_rls: boolean;
  columns: Array<{ name: string; data_type: string; nullable: string }>;
  constraints: Array<{ type: string; definition: string }>;
  policies: Array<{ command: string; roles: string[] }>;
  grants: Array<{ grantee: string; privilege: string }>;
}

const snapshot = JSON.parse(
  await readFile(
    new URL("./fixtures/schema-detail-contract.json", import.meta.url),
    "utf8"
  )
) as { public_tables: CatalogTable[] };

const byName = new Map(snapshot.public_tables.map((table) => [table.table, table]));

test("application table allowlist matches the checked-in sandbox schema contract", () => {
  assert.deepEqual([...FTREE_TABLES].sort(), snapshot.public_tables.map((t) => t.table).sort());
  assert.equal(snapshot.public_tables.length, 29);
});

test("every public table has RLS and FORCE RLS enabled", () => {
  for (const table of snapshot.public_tables) {
    assert.equal(table.rls_enabled, true, `${table.table} must enable RLS`);
    assert.equal(table.force_rls, true, `${table.table} must force RLS`);
  }
});

test("every tenant table has a UUID user_id ownership column", () => {
  for (const name of TENANT_TABLES) {
    const table = byName.get(name);
    assert.ok(table, `missing catalog table ${name}`);
    const owner = table.columns.find((column) => column.name === "user_id");
    assert.equal(owner?.data_type, "uuid", `${name}.user_id must be UUID`);
    assert.ok(owner, `${name} must have a user_id column`);
  }
});

test("shared graph rules remain the only public table without tenant user_id", () => {
  assert.deepEqual(SHARED_READ_ONLY_TABLES, ["graph_relationship_rules"]);
  const shared = byName.get("graph_relationship_rules");
  assert.ok(shared);
  assert.equal(shared.columns.some((column) => column.name === "user_id"), false);
  assert.deepEqual(shared.policies.map((policy) => policy.command), ["SELECT"]);
});

test("append-only and restricted-writer table classifications match catalog grants", () => {
  const expectedAppendOnly = snapshot.public_tables
    .filter((table) => {
      const grants = new Set(table.grants.map((grant) => grant.privilege));
      return grants.has("SELECT") && grants.has("INSERT") &&
        !grants.has("UPDATE") && !grants.has("DELETE") &&
        table.table !== "graph_edge_history";
    })
    .map((table) => table.table)
    .sort();
  assert.deepEqual([...AUTHENTICATED_APPEND_ONLY_TABLES].sort(), expectedAppendOnly);

  const history = byName.get("graph_edge_history");
  assert.ok(history);
  assert.deepEqual(RESTRICTED_WRITER_TABLES, ["graph_edge_history"]);
  assert.ok(history.grants.some((grant) =>
    grant.grantee === "ftree_history_writer" && grant.privilege === "INSERT"
  ));
  assert.equal(history.grants.some((grant) =>
    grant.grantee === "authenticated" && grant.privilege === "INSERT"
  ), false);
});


test("read-only API resource routes cover every tenant table exactly once", () => {
  const resourceTables = Object.values(RESOURCE_TABLES).sort();
  assert.deepEqual(resourceTables, [...TENANT_TABLES].sort());
  assert.equal(new Set(resourceTables).size, resourceTables.length);
});
