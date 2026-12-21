import type { QueryResultRow } from "pg";
import type { UserTransaction } from "../db/tenant.js";
import { InputValidationError } from "./errors.js";

export const SOURCE_INDEPENDENCE_RELATIONSHIPS = [
  "independent",
  "dependent",
  "partially_dependent",
  "unknown"
] as const;
export type SourceIndependenceRelationship = (typeof SOURCE_INDEPENDENCE_RELATIONSHIPS)[number];

export interface CreateSourceIndependenceAssertionInput {
  readonly source_a_id: string;
  readonly source_b_id: string;
  readonly relationship: SourceIndependenceRelationship;
  readonly rationale: string;
  readonly methodology_version: string;
}

export interface SourceIndependenceAssertionRecord extends QueryResultRow {
  id: string;
  source_a_id: string;
  source_b_id: string;
  relationship: SourceIndependenceRelationship;
  rationale: string;
  methodology_version: string;
  created_at: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function createSourceIndependenceAssertion(
  tx: UserTransaction,
  input: CreateSourceIndependenceAssertionInput
): Promise<SourceIndependenceAssertionRecord> {
  if (!UUID_PATTERN.test(input.source_a_id) || !UUID_PATTERN.test(input.source_b_id)) {
    throw new InputValidationError("source IDs must be UUIDs");
  }
  if (input.source_a_id.toLowerCase() === input.source_b_id.toLowerCase()) {
    throw new InputValidationError("source IDs must be different");
  }
  if (!(SOURCE_INDEPENDENCE_RELATIONSHIPS as readonly string[]).includes(input.relationship)) {
    throw new InputValidationError("relationship is invalid");
  }

  const rationale = input.rationale.trim();
  if (rationale.length < 10 || rationale.length > 5000) {
    throw new InputValidationError("rationale must contain 10 to 5000 characters");
  }
  const methodologyVersion = input.methodology_version.trim();
  if (!methodologyVersion || methodologyVersion.length > 100) {
    throw new InputValidationError("methodology_version must contain 1 to 100 characters");
  }

  // Canonical order is required by the database CHECK constraint.
  const [sourceA, sourceB] = [input.source_a_id.toLowerCase(), input.source_b_id.toLowerCase()].sort();
  const result = await tx.query<SourceIndependenceAssertionRecord>(
    `INSERT INTO public.source_independence_assertions
      (user_id, source_a_id, source_b_id, relationship, rationale, methodology_version)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, source_a_id, source_b_id, relationship, rationale, methodology_version, created_at`,
    [tx.userId, sourceA, sourceB, input.relationship, rationale, methodologyVersion]
  );
  const row = result.rows[0];
  if (!row) throw new Error("Source independence assertion insert returned no row");
  return row;
}

export function isSourceIndependenceAssertionForeignKeyViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: unknown }).code === "23503";
}
