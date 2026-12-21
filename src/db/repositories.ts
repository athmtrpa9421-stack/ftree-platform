import type { QueryResultRow } from "pg";
import type { UserTransaction } from "./tenant.js";
import { TENANT_TABLES, type FtreeTable } from "./schema.js";

export type TenantTable = (typeof TENANT_TABLES)[number];
const TENANT_TABLE_SET = new Set<string>(TENANT_TABLES);

export interface PageOptions {
  readonly limit?: number;
  readonly offset?: number;
}

function normalizePage(options: PageOptions = {}): { limit: number; offset: number } {
  const requestedLimit = options.limit ?? 25;
  const requestedOffset = options.offset ?? 0;
  if (!Number.isInteger(requestedLimit) || requestedLimit < 1) {
    throw new Error("Page limit must be a positive integer");
  }
  if (!Number.isSafeInteger(requestedOffset) || requestedOffset < 0 || requestedOffset > 10_000) {
    throw new Error("Page offset must be an integer between 0 and 10000");
  }
  return { limit: Math.min(requestedLimit, 100), offset: requestedOffset };
}

/** Fetch one row from an allowlisted tenant table. Explicit owner predicate supplements RLS. */
export async function findOwnedById<R extends QueryResultRow = QueryResultRow>(
  tx: UserTransaction,
  table: TenantTable,
  id: string
): Promise<R | null> {
  if (!TENANT_TABLE_SET.has(table)) {
    throw new Error(`Table is not an allowlisted tenant table: ${table satisfies FtreeTable}`);
  }
  const result = await tx.query<R>(
    `SELECT * FROM public."${table}" WHERE id = $1 AND user_id = $2 LIMIT 1`,
    [id, tx.userId]
  );
  return result.rows[0] ?? null;
}

/** List rows from an allowlisted tenant table using stable UUID ordering and bounded pagination. */
export async function listOwned<R extends QueryResultRow = QueryResultRow>(
  tx: UserTransaction,
  table: TenantTable,
  options: PageOptions = {}
): Promise<R[]> {
  if (!TENANT_TABLE_SET.has(table)) {
    throw new Error(`Table is not an allowlisted tenant table: ${table satisfies FtreeTable}`);
  }
  const { limit, offset } = normalizePage(options);
  const result = await tx.query<R>(
    `SELECT * FROM public."${table}" WHERE user_id = $1 ORDER BY id ASC LIMIT $2 OFFSET $3`,
    [tx.userId, limit, offset]
  );
  return result.rows;
}

/** Count rows visible to the current tenant; RLS and an explicit owner predicate both apply. */
export async function countOwned(
  tx: UserTransaction,
  table: TenantTable
): Promise<number> {
  if (!TENANT_TABLE_SET.has(table)) {
    throw new Error(`Table is not an allowlisted tenant table: ${table satisfies FtreeTable}`);
  }
  const result = await tx.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM public."${table}" WHERE user_id = $1`,
    [tx.userId]
  );
  const count = Number(result.rows[0]?.count ?? "0");
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error("Database returned an invalid tenant row count");
  }
  return count;
}

export interface GraphRelationshipRule extends QueryResultRow {
  relationship_type: string;
  source_node_type: string;
  target_node_type: string;
  description: string;
  is_active: boolean;
  created_at: string;
}

/** Read shared graph rules; this table has its own authenticated SELECT RLS policy and no user_id. */
export async function listGraphRelationshipRules(
  tx: UserTransaction,
  options: { readonly includeInactive?: boolean } = {}
): Promise<GraphRelationshipRule[]> {
  const result = await tx.query<GraphRelationshipRule>(
    "SELECT relationship_type, source_node_type, target_node_type, description, is_active, created_at FROM public.graph_relationship_rules WHERE ($1::boolean OR is_active = true) ORDER BY relationship_type ASC",
    [options.includeInactive ?? false]
  );
  return result.rows;
}
