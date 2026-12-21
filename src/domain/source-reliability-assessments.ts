import type { QueryResultRow } from "pg";
import type { UserTransaction } from "../db/tenant.js";
import { InputValidationError } from "./errors.js";

export interface CreateSourceReliabilityAssessmentInput {
  readonly source_id: string;
  readonly reliability_score: number;
  readonly rationale: string;
  readonly methodology_version: string;
  readonly assessment_basis?: Record<string, unknown>;
}

export interface SourceReliabilityAssessmentRecord extends QueryResultRow {
  id: string;
  source_id: string;
  reliability_score: string | number;
  rationale: string;
  methodology_version: string;
  assessment_basis: Record<string, unknown>;
  created_at: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_BASIS_BYTES = 16 * 1024;

export async function createSourceReliabilityAssessment(
  tx: UserTransaction,
  input: CreateSourceReliabilityAssessmentInput
): Promise<SourceReliabilityAssessmentRecord> {
  if (!UUID_PATTERN.test(input.source_id)) {
    throw new InputValidationError("source_id must be a UUID");
  }
  if (!Number.isFinite(input.reliability_score) || input.reliability_score < 0 || input.reliability_score > 1) {
    throw new InputValidationError("reliability_score must be between 0 and 1");
  }

  const rationale = input.rationale.trim();
  if (rationale.length < 10 || rationale.length > 5000) {
    throw new InputValidationError("rationale must contain 10 to 5000 characters");
  }

  const methodologyVersion = input.methodology_version.trim();
  if (!methodologyVersion || methodologyVersion.length > 100) {
    throw new InputValidationError("methodology_version must contain 1 to 100 characters");
  }

  const assessmentBasis = input.assessment_basis ?? {};
  if (typeof assessmentBasis !== "object" || assessmentBasis === null || Array.isArray(assessmentBasis)) {
    throw new InputValidationError("assessment_basis must be a JSON object");
  }

  let serializedBasis: string;
  try {
    serializedBasis = JSON.stringify(assessmentBasis);
  } catch {
    throw new InputValidationError("assessment_basis must be JSON serializable");
  }
  if (new TextEncoder().encode(serializedBasis).byteLength > MAX_BASIS_BYTES) {
    throw new InputValidationError("assessment_basis exceeds 16 KB");
  }

  const result = await tx.query<SourceReliabilityAssessmentRecord>(
    `INSERT INTO public.source_reliability_assessments
      (user_id, source_id, reliability_score, rationale, methodology_version, assessment_basis)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)
     RETURNING id, source_id, reliability_score, rationale,
               methodology_version, assessment_basis, created_at`,
    [tx.userId, input.source_id, input.reliability_score, rationale, methodologyVersion, serializedBasis]
  );

  const row = result.rows[0];
  if (!row) throw new Error("Source reliability assessment insert returned no row");
  return row;
}

export function isSourceReliabilityAssessmentForeignKeyViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: unknown }).code === "23503";
}
