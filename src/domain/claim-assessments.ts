import type { QueryResultRow } from "pg";
import type { UserTransaction } from "../db/tenant.js";
import { InputValidationError } from "./errors.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface CreateClaimAssessmentInput {
  readonly claim_id: string;
}

export interface ClaimAssessmentRecord extends QueryResultRow {
  id: string;
  user_id: string;
  claim_id: string;
  evidence_count: number;
  supporting_weight: string | number;
  contradicting_weight: string | number;
  contextual_weight: string | number;
  average_quality_score: string | number;
  confidence_score: string | number;
  evidence_coverage_score: string | number;
  contradiction_level: string | number;
  uncertainty_score: string | number;
  direction: "supporting" | "contradicting" | "balanced" | "none";
  outcome: "supporting" | "contradicting" | "conflicting_evidence" | "insufficient_evidence";
  methodology_version: string;
  rationale: Record<string, unknown>;
  created_at: string;
}

export interface ClaimAssessmentEvidenceSnapshot extends QueryResultRow {
  id: string;
  evidence_id: string;
  evidence_kind: "supports" | "contradicts" | "contextualizes";
  source_id: string;
  source_title: string;
  source_url: string | null;
  source_fingerprint: string;
  reliability: string | number;
  relevance: string | number;
  directness: string | number;
  recency: string | number;
  source_independence: string | number;
  quality_score: string | number;
  excerpt_snapshot: string | null;
  created_at: string;
}

export interface CreatedClaimAssessment {
  assessment: ClaimAssessmentRecord;
  evidence: ClaimAssessmentEvidenceSnapshot[];
}

/**
 * Execute the recovered historical FTREE v1.0 assessment function.
 * The HTTP caller cannot submit scores or factor overrides.
 */
export async function createClaimAssessment(
  tx: UserTransaction,
  input: CreateClaimAssessmentInput
): Promise<CreatedClaimAssessment> {
  if (!UUID_PATTERN.test(input.claim_id)) {
    throw new InputValidationError("claim_id must be a valid UUID");
  }

  const created = await tx.query<{ assessment_id: string }>(
    "SELECT public.ftree_assess_claim_v1($1::uuid) AS assessment_id",
    [input.claim_id]
  );
  const assessmentId = created.rows[0]?.assessment_id;
  if (!assessmentId) {
    throw new Error("Claim assessment function returned no assessment ID");
  }

  const assessmentResult = await tx.query<ClaimAssessmentRecord>(
    "SELECT id, user_id, claim_id, evidence_count, supporting_weight, contradicting_weight, contextual_weight, " +
    "average_quality_score, confidence_score, evidence_coverage_score, contradiction_level, uncertainty_score, " +
    "direction, outcome, methodology_version, rationale, created_at " +
    "FROM public.claim_assessments WHERE id = $1 AND user_id = $2",
    [assessmentId, tx.userId]
  );
  const assessment = assessmentResult.rows[0];
  if (!assessment) {
    throw new Error("Claim assessment was created but is not visible to its owner");
  }

  const evidenceResult = await tx.query<ClaimAssessmentEvidenceSnapshot>(
    "SELECT id, evidence_id, evidence_kind, source_id, source_title, source_url, source_fingerprint, " +
    "reliability, relevance, directness, recency, source_independence, quality_score, excerpt_snapshot, created_at " +
    "FROM public.claim_assessment_evidence WHERE assessment_id = $1 AND user_id = $2 ORDER BY evidence_id ASC",
    [assessmentId, tx.userId]
  );

  return { assessment, evidence: evidenceResult.rows };
}
