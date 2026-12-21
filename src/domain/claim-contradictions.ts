import type { QueryResultRow } from "pg";
import type { UserTransaction } from "../db/tenant.js";
import { InputValidationError } from "./errors.js";

export const CONTRADICTION_TYPES = [
  "direct",
  "contextual",
  "temporal",
  "methodological",
  "scope",
  "other"
] as const;
export type ContradictionType = (typeof CONTRADICTION_TYPES)[number];

export interface CreateClaimContradictionInput {
  readonly claim_a_id: string;
  readonly claim_b_id: string;
  readonly contradiction_type: ContradictionType;
  readonly severity: number;
  readonly description: string;
}

export interface ClaimContradictionRecord extends QueryResultRow {
  id: string;
  claim_a_id: string;
  claim_b_id: string;
  contradiction_type: ContradictionType;
  severity: string | number;
  description: string;
  created_at: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function createClaimContradiction(
  tx: UserTransaction,
  input: CreateClaimContradictionInput
): Promise<ClaimContradictionRecord> {
  if (!UUID_PATTERN.test(input.claim_a_id) || !UUID_PATTERN.test(input.claim_b_id)) {
    throw new InputValidationError("claim IDs must be UUIDs");
  }
  if (input.claim_a_id.toLowerCase() === input.claim_b_id.toLowerCase()) {
    throw new InputValidationError("claim IDs must be different");
  }
  if (!(CONTRADICTION_TYPES as readonly string[]).includes(input.contradiction_type)) {
    throw new InputValidationError("contradiction_type is invalid");
  }
  if (!Number.isFinite(input.severity) || input.severity < 0 || input.severity > 1) {
    throw new InputValidationError("severity must be between 0 and 1");
  }

  const description = input.description.trim();
  if (description.length < 10 || description.length > 5000) {
    throw new InputValidationError("description must contain 10 to 5000 characters");
  }

  // The database requires claim_a_id < claim_b_id; canonicalize UUID order.
  const [claimA, claimB] = [input.claim_a_id.toLowerCase(), input.claim_b_id.toLowerCase()].sort();
  const result = await tx.query<ClaimContradictionRecord>(
    `INSERT INTO public.claim_contradictions
      (user_id, claim_a_id, claim_b_id, contradiction_type, severity, description)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, claim_a_id, claim_b_id, contradiction_type, severity, description, created_at`,
    [tx.userId, claimA, claimB, input.contradiction_type, input.severity, description]
  );
  const row = result.rows[0];
  if (!row) throw new Error("Claim contradiction insert returned no row");
  return row;
}

export function isClaimContradictionForeignKeyViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: unknown }).code === "23503";
}
