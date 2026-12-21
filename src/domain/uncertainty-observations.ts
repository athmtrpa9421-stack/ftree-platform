import type { QueryResultRow } from "pg";
import type { UserTransaction } from "../db/tenant.js";
import { InputValidationError } from "./errors.js";

export const UNCERTAINTY_OBSERVATION_TYPES = [
  "evidence_gap",
  "source_conflict",
  "temporal_uncertainty",
  "scope_ambiguity",
  "methodological_limit",
  "other"
] as const;
export type UncertaintyObservationType = (typeof UNCERTAINTY_OBSERVATION_TYPES)[number];

export interface CreateUncertaintyObservationInput {
  readonly claim_id: string;
  readonly observation_type: UncertaintyObservationType;
  readonly severity: number;
  readonly description: string;
}

export interface UncertaintyObservationRecord extends QueryResultRow {
  id: string;
  claim_id: string;
  observation_type: UncertaintyObservationType;
  severity: string | number;
  description: string;
  created_at: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function createUncertaintyObservation(
  tx: UserTransaction,
  input: CreateUncertaintyObservationInput
): Promise<UncertaintyObservationRecord> {
  if (!UUID_PATTERN.test(input.claim_id)) {
    throw new InputValidationError("claim_id must be a UUID");
  }
  if (!(UNCERTAINTY_OBSERVATION_TYPES as readonly string[]).includes(input.observation_type)) {
    throw new InputValidationError("Observation type is invalid");
  }
  if (!Number.isFinite(input.severity) || input.severity < 0 || input.severity > 1) {
    throw new InputValidationError("severity must be a number between 0 and 1");
  }
  const description = input.description.trim();
  if (description.length < 10 || description.length > 5000) {
    throw new InputValidationError("description must contain 10 to 5000 characters");
  }

  const result = await tx.query<UncertaintyObservationRecord>(
    "INSERT INTO public.uncertainty_observations (user_id, claim_id, observation_type, severity, description) VALUES ($1, $2, $3, $4, $5) RETURNING id, claim_id, observation_type, severity, description, created_at",
    [tx.userId, input.claim_id, input.observation_type, input.severity, description]
  );
  const row = result.rows[0];
  if (!row) throw new Error("Uncertainty observation insert returned no row");
  return row;
}

export function isUncertaintyObservationForeignKeyViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: unknown }).code === "23503";
}
