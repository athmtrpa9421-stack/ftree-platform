import { Client, type QueryResult, type QueryResultRow } from "pg";
import type { TransactionClient, TransactionPool } from "../db/tenant.js";

export interface HyperdriveBinding {
  readonly connectionString: string;
}

/** Narrow pg.Client facade needed by this adapter and its isolated tests. */
export interface HyperdrivePgClient {
  connect(): Promise<void>;
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[]
  ): Promise<QueryResult<R>>;
  end(): Promise<void>;
}

export type HyperdriveClientFactory = (connectionString: string) => HyperdrivePgClient;

function createDefaultClient(connectionString: string): HyperdrivePgClient {
  const client = new Client({
    connectionString,
    application_name: "ftree-cloudflare-worker"
  });

  return {
    async connect(): Promise<void> {
      await client.connect();
    },
    query<R extends QueryResultRow = QueryResultRow>(
      text: string,
      values?: unknown[]
    ): Promise<QueryResult<R>> {
      return client.query<R>(text, values);
    },
    async end(): Promise<void> {
      await client.end();
    }
  };
}

/**
 * Build a transaction-pool adapter for Cloudflare Hyperdrive.
 *
 * A new pg Client is opened per transaction; Hyperdrive owns the regional
 * connection pool. No connection is opened until connect() is called.
 */
export function createHyperdriveTransactionPool(
  binding: HyperdriveBinding,
  clientFactory: HyperdriveClientFactory = createDefaultClient
): TransactionPool {
  const connectionString = binding?.connectionString;
  if (
    typeof connectionString !== "string" ||
    !(connectionString.toLowerCase().startsWith("postgres://") ||
      connectionString.toLowerCase().startsWith("postgresql://"))
  ) {
    throw new Error("A valid Hyperdrive PostgreSQL connection string is required");
  }

  return {
    async connect(): Promise<TransactionClient> {
      const client = clientFactory(connectionString);
      try {
        await client.connect();
      } catch (error) {
        try {
          await client.end();
        } catch {
          // Keep the original connection error.
        }
        throw error;
      }

      let released = false;
      return {
        query<R extends QueryResultRow = QueryResultRow>(
          text: string,
          values?: unknown[]
        ): Promise<QueryResult<R>> {
          return client.query<R>(text, values);
        },
        async release(): Promise<void> {
          if (released) return;
          released = true;
          await client.end();
        }
      };
    }
  };
}
