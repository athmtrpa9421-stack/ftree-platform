import type { QueryResultRow } from "pg";
import type { UserTransaction } from "../db/tenant.js";
import { InputValidationError } from "./errors.js";

export interface CreateEvidenceProvenanceSnapshotInput {
  readonly evidence_id: string;
}

export interface EvidenceProvenanceSnapshotRecord extends QueryResultRow {
  id: string;
  evidence_id: string;
  source_id: string;
  evidence_kind: string;
  evidence_excerpt: string | null;
  evidence_locator: string | null;
  evidence_assessment_notes: string | null;
  source_title: string;
  source_publisher: string | null;
  source_type: string;
  source_url: string | null;
  source_version_label: string | null;
  source_published_at: string | null;
  source_accessed_at: string;
  source_content_hash: string | null;
  source_metadata: Record<string, unknown>;
  snapshot_hash: string | null;
  captured_at: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function createEvidenceProvenanceSnapshot(
  tx: UserTransaction,
  input: CreateEvidenceProvenanceSnapshotInput
): Promise<EvidenceProvenanceSnapshotRecord | null> {
  if (!UUID_PATTERN.test(input.evidence_id)) {
    throw new InputValidationError("evidence_id must be a UUID");
  }

  // Lock both tenant-owned rows so evidence/source values cannot change
  // between the ownership check and the immutable snapshot INSERT.
  const locked = await tx.query<{ id: string }>(
    `SELECT e.id
       FROM public.evidence_records AS e
       JOIN public.research_sources AS s
         ON s.id = e.source_id
        AND s.user_id = e.user_id
      WHERE e.id = $1
        AND e.user_id = $2
      FOR SHARE OF e, s`,
    [input.evidence_id, tx.userId]
  );
  if (!locked.rows[0]) return null;

  // Preserve historical FTREE behavior: snapshot_hash mirrors source.content_hash.
  const result = await tx.query<EvidenceProvenanceSnapshotRecord>(
    `INSERT INTO public.evidence_provenance_snapshots
      (user_id, evidence_id, source_id, evidence_kind, evidence_excerpt,
       evidence_locator, evidence_assessment_notes, source_title, source_publisher,
       source_type, source_url, source_version_label, source_published_at,
       source_accessed_at, source_content_hash, source_metadata, snapshot_hash)
     SELECT e.user_id, e.id, s.id, e.evidence_kind, e.excerpt,
            e.locator, e.assessment_notes, s.title, s.publisher,
            s.source_type, s.source_url, s.version_label, s.published_at,
            s.accessed_at, s.content_hash, s.metadata, s.content_hash
       FROM public.evidence_records AS e
       JOIN public.research_sources AS s
         ON s.id = e.source_id
        AND s.user_id = e.user_id
      WHERE e.id = $2
        AND e.user_id = $1
     RETURNING id, evidence_id, source_id, evidence_kind, evidence_excerpt,
               evidence_locator, evidence_assessment_notes, source_title,
               source_publisher, source_type, source_url, source_version_label,
               source_published_at, source_accessed_at, source_content_hash,
               source_metadata, snapshot_hash, captured_at`,
    [tx.userId, input.evidence_id]
  );

  return result.rows[0] ?? null;
}

export function isEvidenceProvenanceSnapshotForeignKeyViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: unknown }).code === "23503";
}
