import type { QueryResultRow } from "pg";
import type { TransactionPool } from "../db/tenant.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type ExternalIdentityProvider = "cloudflare_access" | "github";

export interface ExternalIdentityMapping {
  readonly provider: ExternalIdentityProvider;
  readonly issuer: string;
  readonly subject: string;
}

export type FtreeIdentityResolver = (
  identity: ExternalIdentityMapping
) => Promise<string | null>;

/**
 * Resolve a verified external identity to an existing FTREE auth.users UUID.
 * This is lookup-only: it never creates, links, or matches accounts by email.
 */
export async function resolveFtreeUserId(
  pool: TransactionPool,
  identity: ExternalIdentityMapping
): Promise<string | null> {
  let issuer: URL;
  try {
    issuer = new URL(identity.issuer);
  } catch {
    throw new Error("A valid identity issuer URL is required");
  }

  if (
    issuer.protocol !== "https:" ||
    issuer.origin !== identity.issuer ||
    !identity.subject.trim() ||
    identity.subject.length > 512
  ) {
    throw new Error("External identity issuer or subject is invalid");
  }

  const client = await pool.connect();
  try {
    const result = await client.query<QueryResultRow & { user_id: string | null }>(
      "SELECT ftree_private.resolve_external_identity($1, $2, $3) AS user_id",
      [identity.provider, identity.issuer, identity.subject]
    );
    const userId = result.rows[0]?.user_id ?? null;
    if (userId === null) return null;
    if (typeof userId !== "string" || !UUID_PATTERN.test(userId)) {
      throw new Error("Identity mapping returned an invalid FTREE user UUID");
    }
    return userId;
  } finally {
    await client.release();
  }
}
