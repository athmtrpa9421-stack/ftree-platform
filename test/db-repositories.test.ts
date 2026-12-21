import assert from "node:assert/strict";
import test from "node:test";
import type { QueryResult, QueryResultRow } from "pg";
import type { UserTransaction } from "../src/db/tenant.js";
import {
  countOwned,
  findOwnedById,
  listGraphRelationshipRules,
  listOwned,
  type TenantTable
} from "../src/db/repositories.js";

const USER_ID = "11111111-1111-4111-8111-111111111111";

function fakeTransaction(rows: QueryResultRow[] = []) {
  const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
  const tx: UserTransaction = {
    userId: USER_ID,
    async query<R extends QueryResultRow = QueryResultRow>(
      sql: string,
      values?: readonly unknown[]
    ): Promise<QueryResult<R>> {
      calls.push({ sql, values });
      return {
        rows: rows as R[],
        command: "SELECT",
        rowCount: rows.length,
        oid: 0,
        fields: []
      };
    }
  };
  return { tx, calls };
}

test("findOwnedById applies an explicit tenant predicate as defense in depth", async () => {
  const { tx, calls } = fakeTransaction([{ id: "row-1" }]);
  const row = await findOwnedById(tx, "research_sources", "row-1");
  assert.deepEqual(row, { id: "row-1" });
  assert.match(calls[0]?.sql ?? "", /WHERE id = \$1 AND user_id = \$2/);
  assert.deepEqual(calls[0]?.values, ["row-1", USER_ID]);
});

test("listOwned uses bounded pagination and tenant ownership", async () => {
  const { tx, calls } = fakeTransaction([{ id: "a" }, { id: "b" }]);
  const rows = await listOwned(tx, "technical_claims", { limit: 500, offset: 20 });
  assert.equal(rows.length, 2);
  assert.match(calls[0]?.sql ?? "", /WHERE user_id = \$1 ORDER BY id ASC LIMIT \$2 OFFSET \$3/);
  assert.deepEqual(calls[0]?.values, [USER_ID, 100, 20]);
});

test("listOwned rejects unsafe pagination values", async () => {
  const { tx, calls } = fakeTransaction();
  await assert.rejects(listOwned(tx, "domains", { limit: 0 }), /positive integer/);
  await assert.rejects(listOwned(tx, "domains", { offset: -1 }), /between 0 and 10000/);
  await assert.rejects(listOwned(tx, "domains", { offset: 10_001 }), /between 0 and 10000/);
  assert.equal(calls.length, 0);
});

test("tenant repositories reject a runtime table outside the allowlist", async () => {
  const { tx, calls } = fakeTransaction();
  await assert.rejects(
    findOwnedById(tx, "graph_relationship_rules" as TenantTable, "x"),
    /not an allowlisted tenant table/
  );
  assert.equal(calls.length, 0);
});

test("countOwned returns a safe integer scoped to the tenant", async () => {
  const { tx, calls } = fakeTransaction([{ count: "17" }]);
  assert.equal(await countOwned(tx, "evidence_records"), 17);
  assert.match(calls[0]?.sql ?? "", /COUNT\(\*\)::text AS count.*WHERE user_id = \$1/);
  assert.deepEqual(calls[0]?.values, [USER_ID]);
});

test("shared graph relationship rules use their separate read-only path", async () => {
  const { tx, calls } = fakeTransaction([{ relationship_type: "supports", is_active: true }]);
  const rows = await listGraphRelationshipRules(tx);
  assert.equal(rows.length, 1);
  assert.match(calls[0]?.sql ?? "", /public\.graph_relationship_rules/);
  assert.doesNotMatch(calls[0]?.sql ?? "", /user_id/);
  assert.deepEqual(calls[0]?.values, [false]);
});

test("shared graph rules can include inactive reference rows when explicitly requested", async () => {
  const { tx, calls } = fakeTransaction([]);
  await listGraphRelationshipRules(tx, { includeInactive: true });
  assert.deepEqual(calls[0]?.values, [true]);
});
