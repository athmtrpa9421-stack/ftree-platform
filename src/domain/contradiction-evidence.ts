import type { QueryResultRow } from "pg";
import type { UserTransaction } from "../db/tenant.js";
import { InputValidationError } from "./errors.js";

export interface CreateContradictionEvidenceInput {
  readonly contradiction_id: string;
  readonly evidence_id: string;
}

export interface ContradictionEvidenceRecord extends QueryResultRow {
  id: string;
  contradiction_id: string;
  evidence_id: string;
  evidence_claim_id: string;
  evidence_kind: string;
  excerpt_snapshot: string | null;
  locator_snapshot: string | null;
  assessment_notes_snapshot: string | null;
  created_at: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function createContradictionEvidence(
  tx: UserTransaction,
  input: CreateContradictionEvidenceInput
): Promise<ContradictionEvidenceRecord | null> {
  if (!UUID_PATTERN.test(input.contradiction_id) || !UUID_PATTERN.test(input.evidence_id)) {
    throw new InputValidationError("contradiction_id and evidence_id must be UUIDs");
  }

  // The evidence must belong to one of the contradiction's two claims.
  // Snapshot fields are copied from the stored evidence row, never caller input.
  const result = await tx.query<ContradictionEvidenceRecord>(
    `INSERT INTO public.contradiction_evidence
      (user_id, contradiction_id, evidence_id, evidence_claim_id,
       evidence_kind, excerpt_snapshot, locator_snapshot, assessment_notes_snapshot)
     SELECT $1, c.id, e.id, e.claim_id,
            e.evidence_kind, e.excerpt, e.locator, e.assessment_notes
     FROM public.claim_contradictions c
     JOIN public.evidence_records e
       ON e.id = $3
      AND e.user_id = $1
      AND e.claim_id IN (c.claim_a_id, c.claim_b_id)
     WHERE c.id = $2
       AND c.user_id = $1
     RETURNING id, contradiction_id, evidence_id, evidence_claim_id,
               evidence_kind, excerpt_snapshot, locator_snapshot,
               assessment_notes_snapshot, created_at`,
    [tx.userId, input.contradiction_id, input.evidence_id]
  );
  return result.rows[0] ?? null;
}

function postgresCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

export function isContradictionEvidenceForeignKeyViolation(error: unknown): boolean {
  return postgresCode(error) === "23503";
}

export function isContradictionEvidenceUniqueViolation(error: unknown): boolean {
  return postgresCode(error) === "23505";
}
