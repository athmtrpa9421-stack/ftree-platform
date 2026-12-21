import type { QueryResult, QueryResultRow } from "pg";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Minimal connection contract shared by node-postgres PoolClient and the
 * one-Client-per-request Hyperdrive adapter. release() may be async for Client.end().
 */
export interface TransactionClient {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[]
  ): Promise<QueryResult<R>>;
  release(): void | Promise<void>;
}

export interface TransactionPool {
  connect(): Promise<TransactionClient>;
}

export interface UserTransaction {
  readonly userId: string;
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[]
  ): Promise<QueryResult<R>>;
}

/**
 * Run application SQL as the Supabase `authenticated` role with a transaction-local JWT subject.
 * The user ID must come from verified server-side authentication, never from request body/header input.
 * Both active and login roles must be non-superuser/non-BYPASSRLS; the login role must be NOINHERIT.
 */
export async function withUserTransaction<T>(
  pool: TransactionPool,
  userId: string,
  work: (tx: UserTransaction) => Promise<T>,
  databaseLoginRole = "ftree_app_login"
): Promise<T> {
  if (!UUID_PATTERN.test(userId)) {
    throw new Error("A valid authenticated user UUID is required");
  }

  const client = await pool.connect();
  let transactionOpen = false;
  let operationFailed = false;

  try {
    await client.query("BEGIN");
    transactionOpen = true;

    // Constant role name: never interpolate a caller-provided SQL identifier.
    await client.query("SET LOCAL ROLE authenticated");
    const roleCheck = await client.query<{
      role: string;
      login_role: string;
      rolsuper: boolean;
      rolbypassrls: boolean;
      login_rolsuper: boolean;
      login_rolbypassrls: boolean;
      login_rolinherit: boolean;
    }>(
      "SELECT current_user AS role, session_user AS login_role, active_role.rolsuper, active_role.rolbypassrls, login_role.rolsuper AS login_rolsuper, login_role.rolbypassrls AS login_rolbypassrls, login_role.rolinherit AS login_rolinherit FROM pg_roles AS active_role JOIN pg_roles AS login_role ON login_role.rolname = session_user WHERE active_role.rolname = current_user"
    );
    const role = roleCheck.rows[0];
    if (
      !role ||
      role.role !== "authenticated" ||
      role.login_role !== databaseLoginRole ||
      role.rolsuper ||
      role.rolbypassrls ||
      role.login_rolsuper ||
      role.login_rolbypassrls ||
      role.login_rolinherit
    ) {
      throw new Error("Database login and authenticated roles must be non-superuser and non-BYPASSRLS; login role must be NOINHERIT");
    }

    await client.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [userId]);

    const identity = await client.query<{ user_id: string | null }>(
      "SELECT auth.uid()::text AS user_id"
    );
    if (identity.rows[0]?.user_id !== userId) {
      throw new Error("Database user context verification failed");
    }

    const result = await work({
      userId,
      query: (text, values = []) => client.query(text, [...values])
    });

    await client.query("COMMIT");
    transactionOpen = false;
    return result;
  } catch (error) {
    operationFailed = true;
    if (transactionOpen) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Preserve the original application/database error.
      }
    }
    throw error;
  } finally {
    try {
      await client.release();
    } catch (releaseError) {
      // Preserve the transaction/application error if one already occurred.
      if (!operationFailed) throw releaseError;
    }
  }
}
