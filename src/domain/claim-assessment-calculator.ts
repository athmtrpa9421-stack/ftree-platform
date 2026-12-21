/**
 * Experimental Claim Assessment calculator.
 * Proposal only: not the historical FTREE methodology and not production-authoritative.
 */
export const CLAIM_ASSESSMENT_METHODOLOGY_VERSION = "claim-assessment-proposal-v0.1" as const;

export const CLAIM_EVIDENCE_KINDS = ["supports", "contradicts", "contextualizes"] as const;
export type ClaimEvidenceKind = (typeof CLAIM_EVIDENCE_KINDS)[number];

export interface ClaimAssessmentEvidenceInput {
  readonly evidenceId: string;
  readonly kind: ClaimEvidenceKind;
  readonly reliability: number;
  readonly relevance: number;
  readonly directness: number;
  readonly recency: number;
  readonly sourceIndependence: number;
}

export interface ClaimAssessmentCoveragePlan {
  /** Number of evidence questions/slots defined for the claim. */
  readonly expectedSlots: number;
  /** Number of those slots with relevant evidence. */
  readonly coveredSlots: number;
}

export interface ClaimAssessmentCalculationInput {
  readonly evidence: readonly ClaimAssessmentEvidenceInput[];
  readonly coveragePlan: ClaimAssessmentCoveragePlan;
}

export interface ClaimAssessmentCalculation {
  readonly methodologyVersion: typeof CLAIM_ASSESSMENT_METHODOLOGY_VERSION;
  readonly evidenceCount: number;
  readonly supportingWeight: number;
  readonly contradictingWeight: number;
  readonly contextualWeight: number;
  readonly averageQualityScore: number;
  readonly evidenceCoverageScore: number;
  readonly contradictionLevel: number;
  readonly confidenceScore: number;
  readonly uncertaintyScore: number;
  readonly direction: "supporting" | "contradicting" | "balanced" | "none";
  readonly outcome: "supporting" | "contradicting" | "conflicting_evidence" | "insufficient_evidence";
  readonly rationale: {
    readonly formula: "geometric-mean-v1";
    readonly directionalWeight: number;
    readonly directionalSeparation: number;
    readonly evidenceStrength: number;
    readonly coveragePlan: ClaimAssessmentCoveragePlan;
    readonly limitations: readonly string[];
  };
}

const MIN_DIRECTIONAL_WEIGHT = 1;
const MIN_COVERAGE_SCORE = 40;
const MIN_AVERAGE_QUALITY = 0.35;
const BALANCED_SEPARATION = 0.2;
const CONFLICT_THRESHOLD = 40;
const MIN_CONFIDENCE = 50;

function assertFactor(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new RangeError(`${name} must be a finite number between 0 and 1`);
  }
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function calculateClaimAssessment(
  input: ClaimAssessmentCalculationInput
): ClaimAssessmentCalculation {
  const { evidence, coveragePlan } = input;

  if (!Array.isArray(evidence)) {
    throw new TypeError("evidence must be an array");
  }
  if (!Number.isInteger(coveragePlan.expectedSlots) || coveragePlan.expectedSlots < 1) {
    throw new RangeError("coveragePlan.expectedSlots must be a positive integer");
  }
  if (!Number.isInteger(coveragePlan.coveredSlots) ||
      coveragePlan.coveredSlots < 0 ||
      coveragePlan.coveredSlots > coveragePlan.expectedSlots) {
    throw new RangeError("coveragePlan.coveredSlots must be an integer within the expected slot count");
  }

  const ids = new Set<string>();
  let supportingWeight = 0;
  let contradictingWeight = 0;
  let contextualWeight = 0;
  let qualityTimesIndependence = 0;
  let independenceTotal = 0;

  for (const item of evidence) {
    const evidenceId = item.evidenceId.trim();
    if (!evidenceId) throw new TypeError("evidenceId must not be blank");
    if (ids.has(evidenceId)) throw new TypeError("evidenceId values must be unique");
    ids.add(evidenceId);

    if (!(CLAIM_EVIDENCE_KINDS as readonly string[]).includes(item.kind)) {
      throw new TypeError("evidence kind is invalid");
    }

    assertFactor("reliability", item.reliability);
    assertFactor("relevance", item.relevance);
    assertFactor("directness", item.directness);
    assertFactor("recency", item.recency);
    assertFactor("sourceIndependence", item.sourceIndependence);

    const quality = Math.pow(
      item.reliability * item.relevance * item.directness * item.recency,
      1 / 4
    );
    const effectiveWeight = quality * item.sourceIndependence;

    qualityTimesIndependence += quality * item.sourceIndependence;
    independenceTotal += item.sourceIndependence;

    if (item.kind === "supports") supportingWeight += effectiveWeight;
    else if (item.kind === "contradicts") contradictingWeight += effectiveWeight;
    else contextualWeight += effectiveWeight;
  }

  const averageQuality = independenceTotal > 0
    ? qualityTimesIndependence / independenceTotal
    : 0;
  const coverage = (coveragePlan.coveredSlots / coveragePlan.expectedSlots) * 100;
  const directionalWeight = supportingWeight + contradictingWeight;
  const directionalSeparation = directionalWeight > 0
    ? Math.abs(supportingWeight - contradictingWeight) / directionalWeight
    : 0;
  const contradictionLevel = directionalWeight > 0
    ? (2 * Math.min(supportingWeight, contradictingWeight) / directionalWeight) * 100
    : 0;
  const evidenceStrength = Math.min(1, directionalWeight / MIN_DIRECTIONAL_WEIGHT);
  const confidence = (coverage / 100) * averageQuality * directionalSeparation * evidenceStrength * 100;
  const uncertainty =
    0.45 * (100 - coverage) +
    0.35 * contradictionLevel +
    0.2 * (100 - averageQuality * 100);

  let direction: ClaimAssessmentCalculation["direction"] = "none";
  if (directionalWeight >= MIN_DIRECTIONAL_WEIGHT) {
    if (directionalSeparation <= BALANCED_SEPARATION) direction = "balanced";
    else direction = supportingWeight > contradictingWeight ? "supporting" : "contradicting";
  }

  let outcome: ClaimAssessmentCalculation["outcome"] = "insufficient_evidence";
  const insufficient =
    directionalWeight < MIN_DIRECTIONAL_WEIGHT ||
    coverage < MIN_COVERAGE_SCORE ||
    averageQuality < MIN_AVERAGE_QUALITY;

  if (!insufficient) {
    if (contradictionLevel >= CONFLICT_THRESHOLD) outcome = "conflicting_evidence";
    else if (direction === "supporting" && confidence >= MIN_CONFIDENCE) outcome = "supporting";
    else if (direction === "contradicting" && confidence >= MIN_CONFIDENCE) outcome = "contradicting";
  }

  return {
    methodologyVersion: CLAIM_ASSESSMENT_METHODOLOGY_VERSION,
    evidenceCount: ids.size,
    supportingWeight: round2(supportingWeight),
    contradictingWeight: round2(contradictingWeight),
    contextualWeight: round2(contextualWeight),
    averageQualityScore: round2(averageQuality),
    evidenceCoverageScore: round2(coverage),
    contradictionLevel: round2(contradictionLevel),
    confidenceScore: round2(confidence),
    uncertaintyScore: round2(Math.min(100, Math.max(0, uncertainty))),
    direction,
    outcome,
    rationale: {
      formula: "geometric-mean-v1",
      directionalWeight: round2(directionalWeight),
      directionalSeparation: round2(directionalSeparation),
      evidenceStrength: round2(evidenceStrength),
      coveragePlan: { ...coveragePlan },
      limitations: [
        "Proposal only; not the historical FTREE assessment function.",
        "Confidence is a heuristic score, not a probability.",
        "Factor values and coverage slots require independently reviewed rubrics."
      ]
    }
  };
}
