import type { QueryResultRow } from "pg";
import type { UserTransaction } from "../db/tenant.js";
import { InputValidationError } from "./errors.js";

export interface CreateDecisionClaimLinkInput {
  readonly decision_id: string; readonly claim_id: string;
  readonly relationship?: string; readonly rationale?: string | null;
}
export interface CreateDecisionContradictionLinkInput {
  readonly decision_id: string; readonly contradiction_id: string; readonly rationale?: string | null;
}
export interface CreateDecisionEvidenceLinkInput {
  readonly decision_id: string; readonly evidence_id: string;
  readonly provenance_snapshot_id?: string | null; readonly rationale?: string | null;
}
export interface CreateDecisionUncertaintyLinkInput {
  readonly decision_id: string; readonly uncertainty_id: string; readonly rationale?: string | null;
}
export interface DecisionClaimLinkRecord extends QueryResultRow {
  id: string; decision_id: string; claim_id: string; relationship: string; rationale: string | null; created_at: string;
}
export interface DecisionContradictionLinkRecord extends QueryResultRow {
  id: string; decision_id: string; contradiction_id: string; rationale: string | null; created_at: string;
}
export interface DecisionEvidenceLinkRecord extends QueryResultRow {
  id: string; decision_id: string; evidence_id: string; provenance_snapshot_id: string | null; rationale: string | null; created_at: string;
}
export interface DecisionUncertaintyLinkRecord extends QueryResultRow {
  id: string; decision_id: string; uncertainty_id: string; rationale: string | null; created_at: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function validateUuid(value: string, field: string): void {
  if (!UUID_PATTERN.test(value)) throw new InputValidationError(field + " must be a UUID");
}
function normalizeRationale(value?: string | null): string | null {
  if (value === undefined || value === null) return null;
  const normalized = value.trim();
  if (normalized.length > 5000) throw new InputValidationError("rationale must not exceed 5000 characters");
  return normalized || null;
}

export async function createDecisionClaimLink(tx: UserTransaction, input: CreateDecisionClaimLinkInput): Promise<DecisionClaimLinkRecord> {
  validateUuid(input.decision_id, "decision_id"); validateUuid(input.claim_id, "claim_id");
  const relationship = (input.relationship ?? "informs").trim();
  if (!relationship || relationship.length > 100) throw new InputValidationError("relationship must contain 1 to 100 characters");
  const result = await tx.query<DecisionClaimLinkRecord>(
    `INSERT INTO public.decision_claim_links (user_id, decision_id, claim_id, relationship, rationale)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, decision_id, claim_id, relationship, rationale, created_at`,
    [tx.userId, input.decision_id, input.claim_id, relationship, normalizeRationale(input.rationale)]
  );
  const row = result.rows[0]; if (!row) throw new Error("Decision claim link insert returned no row"); return row;
}

export async function createDecisionContradictionLink(tx: UserTransaction, input: CreateDecisionContradictionLinkInput): Promise<DecisionContradictionLinkRecord> {
  validateUuid(input.decision_id, "decision_id"); validateUuid(input.contradiction_id, "contradiction_id");
  const result = await tx.query<DecisionContradictionLinkRecord>(
    `INSERT INTO public.decision_contradiction_links (user_id, decision_id, contradiction_id, rationale)
     VALUES ($1, $2, $3, $4)
     RETURNING id, decision_id, contradiction_id, rationale, created_at`,
    [tx.userId, input.decision_id, input.contradiction_id, normalizeRationale(input.rationale)]
  );
  const row = result.rows[0]; if (!row) throw new Error("Decision contradiction link insert returned no row"); return row;
}

export async function createDecisionEvidenceLink(tx: UserTransaction, input: CreateDecisionEvidenceLinkInput): Promise<DecisionEvidenceLinkRecord> {
  validateUuid(input.decision_id, "decision_id"); validateUuid(input.evidence_id, "evidence_id");
  if (input.provenance_snapshot_id !== undefined && input.provenance_snapshot_id !== null) {
    validateUuid(input.provenance_snapshot_id, "provenance_snapshot_id");
  }
  const result = await tx.query<DecisionEvidenceLinkRecord>(
    `INSERT INTO public.decision_evidence_links
      (user_id, decision_id, evidence_id, provenance_snapshot_id, rationale)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, decision_id, evidence_id, provenance_snapshot_id, rationale, created_at`,
    [tx.userId, input.decision_id, input.evidence_id, input.provenance_snapshot_id ?? null, normalizeRationale(input.rationale)]
  );
  const row = result.rows[0]; if (!row) throw new Error("Decision evidence link insert returned no row"); return row;
}

export async function createDecisionUncertaintyLink(tx: UserTransaction, input: CreateDecisionUncertaintyLinkInput): Promise<DecisionUncertaintyLinkRecord> {
  validateUuid(input.decision_id, "decision_id"); validateUuid(input.uncertainty_id, "uncertainty_id");
  const result = await tx.query<DecisionUncertaintyLinkRecord>(
    `INSERT INTO public.decision_uncertainty_links (user_id, decision_id, uncertainty_id, rationale)
     VALUES ($1, $2, $3, $4)
     RETURNING id, decision_id, uncertainty_id, rationale, created_at`,
    [tx.userId, input.decision_id, input.uncertainty_id, normalizeRationale(input.rationale)]
  );
  const row = result.rows[0]; if (!row) throw new Error("Decision uncertainty link insert returned no row"); return row;
}

function hasSqlState(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: unknown }).code === code;
}
export const isDecisionLinkForeignKeyViolation = (error: unknown) => hasSqlState(error, "23503");
export const isDecisionLinkUniqueViolation = (error: unknown) => hasSqlState(error, "23505");
