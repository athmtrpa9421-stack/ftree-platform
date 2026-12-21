import type { QueryResultRow } from "pg";
import type { UserTransaction } from "../db/tenant.js";
import { InputValidationError } from "./errors.js";

export interface CreateResearchSourceVersionInput {
  readonly source_id: string;
}

export interface ResearchSourceVersionRecord extends QueryResultRow {
  id: string;
  source_id: string;
  version_number: number;
  title: string;
  publisher: string | null;
  source_type: string;
  source_url: string | null;
  version_label: string | null;
  published_at: string | null;
  accessed_at: string;
  content_hash: string | null;
  metadata_snapshot: Record<string, unknown>;
  captured_at: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function createResearchSourceVersion(
  tx: UserTransaction,
  input: CreateResearchSourceVersionInput
): Promise<ResearchSourceVersionRecord | null> {
  if (!UUID_PATTERN.test(input.source_id)) {
    throw new InputValidationError("source_id must be a UUID");
  }

  // Lock the owned mutable source row. A second version creator for this source
  // waits here; the following statement gets a fresh READ COMMITTED snapshot.
  const locked = await tx.query<{ id: string }>(
    "SELECT id FROM public.research_sources WHERE id = $1 AND user_id = $2 FOR UPDATE",
    [input.source_id, tx.userId]
  );
  if (!locked.rows[0]) return null;

  const result = await tx.query<ResearchSourceVersionRecord>(
    `INSERT INTO public.research_source_versions
      (user_id, source_id, version_number, title, publisher, source_type, source_url,
       version_label, published_at, accessed_at, content_hash, metadata_snapshot)
     SELECT $1, s.id,
            COALESCE((SELECT MAX(v.version_number)
                        FROM public.research_source_versions AS v
                       WHERE v.user_id = $1 AND v.source_id = s.id), 0) + 1,
            s.title, s.publisher, s.source_type, s.source_url,
            s.version_label, s.published_at, s.accessed_at, s.content_hash, s.metadata
       FROM public.research_sources AS s
      WHERE s.id = $2 AND s.user_id = $1
     RETURNING id, source_id, version_number, title, publisher, source_type,
               source_url, version_label, published_at, accessed_at,
               content_hash, metadata_snapshot, captured_at`,
    [tx.userId, input.source_id]
  );

  return result.rows[0] ?? null;
}

export function isResearchSourceVersionForeignKeyViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: unknown }).code === "23503";
}

export function isResearchSourceVersionUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: unknown }).code === "23505";
}
