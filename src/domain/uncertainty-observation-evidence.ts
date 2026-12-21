import type { QueryResultRow } from "pg";
import type { UserTransaction } from "../db/tenant.js";
import type { EvidenceKind } from "./evidence-records.js";
import { InputValidationError } from "./errors.js";

export interface CreateUncertaintyObservationEvidenceInput {
  readonly observation_id: string;
  readonly evidence_id: string;
}

export interface UncertaintyObservationEvidenceRecord extends QueryResultRow {
  id: string;
  observation_id: string;
  evidence_id: string;
  evidence_kind: EvidenceKind;
  excerpt_snapshot: string | null;
  locator_snapshot: string | null;
  assessment_notes_snapshot: string | null;
  created_at: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Link an observation to evidence for the same claim.
 * Snapshot fields are copied from the owner-scoped evidence row, never supplied by the caller.
 */
export async function createUncertaintyObservationEvidence(
  tx: UserTransaction,
  input: CreateUncertaintyObservationEvidenceInput
): Promise<UncertaintyObservationEvidenceRecord | null> {
  if (!UUID_PATTERN.test(input.observation_id)) {
    throw new InputValidationError("observation_id must be a UUID");
  }
  if (!UUID_PATTERN.test(input.evidence_id)) {
    throw new InputValidationError("evidence_id must be a UUID");
  }

  const result = await tx.query<UncertaintyObservationEvidenceRecord>(
    `INSERT INTO public.uncertainty_observation_evidence
      (user_id, observation_id, evidence_id, evidence_kind, excerpt_snapshot, locator_snapshot, assessment_notes_snapshot)
     SELECT $1, o.id, e.id, e.evidence_kind, e.excerpt, e.locator, e.assessment_notes
       FROM public.uncertainty_observations AS o
       JOIN public.evidence_records AS e
         ON e.user_id = o.user_id
        AND e.claim_id = o.claim_id
      WHERE o.id = $2
        AND o.user_id = $1
        AND e.id = $3
        AND e.user_id = $1
     RETURNING id, observation_id, evidence_id, evidence_kind,
               excerpt_snapshot, locator_snapshot, assessment_notes_snapshot, created_at`,
    [tx.userId, input.observation_id, input.evidence_id]
  );

  return result.rows[0] ?? null;
}

export function isUncertaintyObservationEvidenceForeignKeyViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: unknown }).code === "23503";
}

export function isUncertaintyObservationEvidenceUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: unknown }).code === "23505";
}
