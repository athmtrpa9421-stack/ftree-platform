import type { QueryResultRow } from "pg";
import type { UserTransaction } from "../db/tenant.js";
import { InputValidationError } from "./errors.js";

export const EVIDENCE_KINDS = ["supports", "contradicts", "contextualizes"] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export interface CreateEvidenceRecordInput {
  readonly claim_id: string;
  readonly source_id: string;
  readonly evidence_kind: EvidenceKind;
  readonly excerpt?: string | null;
  readonly locator?: string | null;
  readonly assessment_notes?: string | null;
  readonly collected_at?: string | null;
}

export interface EvidenceRecord extends QueryResultRow {
  id: string;
  claim_id: string;
  source_id: string;
  evidence_kind: EvidenceKind;
  excerpt: string | null;
  locator: string | null;
  assessment_notes: string | null;
  collected_at: string;
  created_at: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requiredUuid(value: string, name: string): string {
  if (!UUID_PATTERN.test(value)) {
    throw new InputValidationError(`${name} must be a valid UUID`);
  }
  return value;
}

function optionalText(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const normalized = value.trim();
  return normalized.length === 0 ? null : normalized;
}

function optionalTimestamp(value: string | null | undefined): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (!Number.isFinite(Date.parse(value))) {
    throw new InputValidationError("collected_at must be a valid timestamp");
  }
  return new Date(value).toISOString();
}

export async function createEvidenceRecord(
  tx: UserTransaction,
  input: CreateEvidenceRecordInput
): Promise<EvidenceRecord> {
  const claimId = requiredUuid(input.claim_id, "claim_id");
  const sourceId = requiredUuid(input.source_id, "source_id");
  if (!(EVIDENCE_KINDS as readonly string[]).includes(input.evidence_kind)) {
    throw new InputValidationError("Evidence kind is invalid");
  }

  const excerpt = optionalText(input.excerpt);
  const locator = optionalText(input.locator);
  const assessmentNotes = optionalText(input.assessment_notes);
  const collectedAt = optionalTimestamp(input.collected_at);

  const result = await tx.query<EvidenceRecord>(
    "INSERT INTO public.evidence_records (user_id, claim_id, source_id, evidence_kind, excerpt, locator, assessment_notes, collected_at) VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8::timestamptz, now())) RETURNING id, claim_id, source_id, evidence_kind, excerpt, locator, assessment_notes, collected_at, created_at",
    [
      tx.userId,
      claimId,
      sourceId,
      input.evidence_kind,
      excerpt,
      locator,
      assessmentNotes,
      collectedAt
    ]
  );
  const row = result.rows[0];
  if (!row) throw new Error("Evidence record insert returned no row");
  return row;
}
