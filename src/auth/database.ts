import type { FastifyRequest } from "fastify";
import { env } from "../config/env.js";
import { getPool } from "../db/pool.js";
import { withUserTransaction, type UserTransaction } from "../db/tenant.js";

/** Bridge verified HTTP identity to the RLS-scoped database transaction. */
export async function withAuthenticatedUserTransaction<T>(
  request: FastifyRequest,
  work: (tx: UserTransaction) => Promise<T>
): Promise<T> {
  const user = request.authUser;
  if (!user) {
    throw new Error("Authenticated request context is required before database access");
  }
  return withUserTransaction(getPool(), user.id, work, env.databaseLoginRole);
}
