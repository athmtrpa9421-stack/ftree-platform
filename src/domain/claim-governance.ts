import type { QueryResultRow } from "pg";
import type { UserTransaction } from "../db/tenant.js";
import { InputValidationError } from "./errors.js";

export const CLAIM_GOVERNANCE_STATUSES = [
  "proposed", "supported", "verified", "disputed", "rejected"
] as const;
export type ClaimGovernanceStatus = (typeof CLAIM_GOVERNANCE_STATUSES)[number];

export interface CreateClaimGovernanceTransitionInput {
  readonly claim_id: string;
  readonly new_status: ClaimGovernanceStatus;
  readonly rationale: string;
  readonly evidence_ids: readonly string[];
}
export interface ClaimGovernanceEventRecord extends QueryResultRow {
  id: string; claim_id: string; previous_status: ClaimGovernanceStatus;
  new_status: ClaimGovernanceStatus; decision_type: string; rationale: string; created_at: string;
}
export interface ClaimGovernanceEvidenceRecord extends QueryResultRow {
  id: string; event_id: string; claim_id: string; evidence_id: string;
  evidence_kind: string; excerpt: string | null; locator: string | null;
  assessment_notes: string | null; created_at: string;
}
export interface ClaimGovernanceTransitionResult {
  event: ClaimGovernanceEventRecord;
  evidence: ClaimGovernanceEvidenceRecord[];
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function createClaimGovernanceTransition(
  tx: UserTransaction,
  input: CreateClaimGovernanceTransitionInput
): Promise<ClaimGovernanceTransitionResult | null> {
  if (!UUID_PATTERN.test(input.claim_id)) throw new InputValidationError("claim_id must be a UUID");
  if (!(CLAIM_GOVERNANCE_STATUSES as readonly string[]).includes(input.new_status)) {
    throw new InputValidationError("new_status is invalid");
  }
  const rationale = input.rationale.trim();
  if (rationale.length < 10 || rationale.length > 5000) {
    throw new InputValidationError("rationale must contain 10 to 5000 characters");
  }
  if (!Array.isArray(input.evidence_ids) || input.evidence_ids.length < 1 || input.evidence_ids.length > 100) {
    throw new InputValidationError("evidence_ids must contain between 1 and 100 UUIDs");
  }
  const evidenceIds = input.evidence_ids.map((id) => {
    if (typeof id !== "string" || !UUID_PATTERN.test(id)) {
      throw new InputValidationError("evidence_ids must contain only UUIDs");
    }
    return id.toLowerCase();
  });
  if (new Set(evidenceIds).size !== evidenceIds.length) {
    throw new InputValidationError("evidence_ids must be unique");
  }

  // The historical stored function owns the transition matrix, evidence-to-claim
  // checks, immutable event/evidence inserts and claim status update atomically.
  const created = await tx.query<{ event_id: string }>(
    "SELECT public.ftree_govern_claim_v1($1::uuid, $2::text, $3::text, $4::uuid[]) AS event_id",
    [input.claim_id, input.new_status, rationale, evidenceIds]
  );
  const eventId = created.rows[0]?.event_id;
  if (!eventId) return null;

  const eventResult = await tx.query<ClaimGovernanceEventRecord>(
    `SELECT id, claim_id, previous_status, new_status, decision_type, rationale, created_at
       FROM public.claim_governance_events
      WHERE id = $1 AND user_id = $2`,
    [eventId, tx.userId]
  );
  const event = eventResult.rows[0];
  if (!event) throw new Error("Claim governance event read-back failed");

  const evidenceResult = await tx.query<ClaimGovernanceEvidenceRecord>(
    `SELECT id, event_id, claim_id, evidence_id, evidence_kind,
            excerpt, locator, assessment_notes, created_at
       FROM public.claim_governance_evidence
      WHERE event_id = $1 AND user_id = $2
      ORDER BY id ASC`,
    [eventId, tx.userId]
  );
  return { event, evidence: evidenceResult.rows };
}

export function isClaimGovernanceNotFoundOrForbidden(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: unknown }).code === "42501";
}
export function isClaimGovernanceConflict(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: unknown }).code === "23503";
}
export function isClaimGovernanceTransitionRejected(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: unknown }).code === "P0001";
}
