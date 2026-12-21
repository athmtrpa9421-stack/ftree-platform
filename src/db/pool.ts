import { Pool, type PoolConfig } from "pg";
import { env } from "../config/env.js";

let pool: Pool | undefined;

export function isDatabaseConfigured(): boolean {
  return Boolean(env.databaseUrl);
}

export function getPool(): Pool {
  if (!env.databaseUrl) {
    throw new Error("DATABASE_URL is not configured");
  }

  if (!pool) {
    const config: PoolConfig = {
      connectionString: env.databaseUrl,
      max: env.databasePoolMax,
      connectionTimeoutMillis: env.databaseConnectionTimeoutMs,
      idleTimeoutMillis: env.databaseIdleTimeoutMs,
      application_name: "ftree-backend-sandbox",
      ...(env.databaseSsl ? { ssl: { rejectUnauthorized: true } } : {})
    };
    pool = new Pool(config);
    pool.on("error", (error) => {
      // Do not log connection strings or credentials.
      console.error("Unexpected idle PostgreSQL client error:", error.message);
    });
  }

  return pool;
}

export async function closePool(): Promise<void> {
  if (pool) {
    const current = pool;
    pool = undefined;
    await current.end();
  }
}
