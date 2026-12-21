import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateClaimAssessment,
  CLAIM_ASSESSMENT_METHODOLOGY_VERSION,
  type ClaimAssessmentEvidenceInput
} from "../src/domain/claim-assessment-calculator.js";

const full = (evidenceId: string, kind: ClaimAssessmentEvidenceInput["kind"], sourceIndependence = 1): ClaimAssessmentEvidenceInput => ({
  evidenceId, kind, reliability: 1, relevance: 1, directness: 1, recency: 1, sourceIndependence
});

test("proposal calculator identifies strong supporting evidence", () => {
  const result = calculateClaimAssessment({
    evidence: [full("e1", "supports"), full("e2", "supports")],
    coveragePlan: { expectedSlots: 5, coveredSlots: 4 }
  });
  assert.equal(result.methodologyVersion, CLAIM_ASSESSMENT_METHODOLOGY_VERSION);
  assert.equal(result.evidenceCount, 2);
  assert.equal(result.supportingWeight, 2);
  assert.equal(result.evidenceCoverageScore, 80);
  assert.equal(result.confidenceScore, 80);
  assert.equal(result.uncertaintyScore, 9);
  assert.equal(result.direction, "supporting");
  assert.equal(result.outcome, "supporting");
});

test("proposal calculator identifies strong contradicting evidence", () => {
  const result = calculateClaimAssessment({
    evidence: [full("e1", "contradicts"), full("e2", "contradicts")],
    coveragePlan: { expectedSlots: 5, coveredSlots: 4 }
  });
  assert.equal(result.contradictingWeight, 2);
  assert.equal(result.direction, "contradicting");
  assert.equal(result.outcome, "contradicting");
});

test("proposal calculator marks balanced evidence as conflicting", () => {
  const result = calculateClaimAssessment({
    evidence: [full("e1", "supports"), full("e2", "contradicts")],
    coveragePlan: { expectedSlots: 5, coveredSlots: 5 }
  });
  assert.equal(result.supportingWeight, 1);
  assert.equal(result.contradictingWeight, 1);
  assert.equal(result.contradictionLevel, 100);
  assert.equal(result.confidenceScore, 0);
  assert.equal(result.uncertaintyScore, 35);
  assert.equal(result.direction, "balanced");
  assert.equal(result.outcome, "conflicting_evidence");
});

test("proposal calculator does not overstate a claim with low coverage", () => {
  const result = calculateClaimAssessment({
    evidence: [full("e1", "supports")],
    coveragePlan: { expectedSlots: 5, coveredSlots: 1 }
  });
  assert.equal(result.evidenceCoverageScore, 20);
  assert.equal(result.confidenceScore, 20);
  assert.equal(result.uncertaintyScore, 36);
  assert.equal(result.direction, "supporting");
  assert.equal(result.outcome, "insufficient_evidence");
});

test("proposal calculator discounts dependent sources and keeps them below minimum evidence weight", () => {
  const result = calculateClaimAssessment({
    evidence: [full("e1", "supports", 0.25), full("e2", "supports", 0.25)],
    coveragePlan: { expectedSlots: 5, coveredSlots: 5 }
  });
  assert.equal(result.supportingWeight, 0.5);
  assert.equal(result.confidenceScore, 50);
  assert.equal(result.direction, "none");
  assert.equal(result.outcome, "insufficient_evidence");
});

test("proposal calculator uses geometric mean to penalize a weak factor", () => {
  const item = { ...full("e1", "supports"), recency: 0.0625 };
  const result = calculateClaimAssessment({
    evidence: [item],
    coveragePlan: { expectedSlots: 1, coveredSlots: 1 }
  });
  assert.equal(result.averageQualityScore, 0.5);
  assert.equal(result.supportingWeight, 0.5);
  assert.equal(result.outcome, "insufficient_evidence");
});

test("proposal calculator handles empty evidence without inventing confidence", () => {
  const result = calculateClaimAssessment({
    evidence: [],
    coveragePlan: { expectedSlots: 3, coveredSlots: 0 }
  });
  assert.equal(result.evidenceCount, 0);
  assert.equal(result.averageQualityScore, 0);
  assert.equal(result.confidenceScore, 0);
  assert.equal(result.direction, "none");
  assert.equal(result.outcome, "insufficient_evidence");
});

test("proposal calculator rejects duplicate evidence IDs and invalid factors", () => {
  assert.throws(() => calculateClaimAssessment({
    evidence: [full("same", "supports"), full("same", "contradicts")],
    coveragePlan: { expectedSlots: 1, coveredSlots: 1 }
  }), /unique/);
  assert.throws(() => calculateClaimAssessment({
    evidence: [{ ...full("e1", "supports"), relevance: 1.2 }],
    coveragePlan: { expectedSlots: 1, coveredSlots: 1 }
  }), /relevance/);
});

test("proposal calculator rejects invalid coverage plans", () => {
  assert.throws(() => calculateClaimAssessment({
    evidence: [],
    coveragePlan: { expectedSlots: 0, coveredSlots: 0 }
  }), /expectedSlots/);
  assert.throws(() => calculateClaimAssessment({
    evidence: [],
    coveragePlan: { expectedSlots: 2, coveredSlots: 3 }
  }), /coveredSlots/);
});

test("proposal calculator enforces the exact minimum directional-weight boundary", () => {
  const accepted = calculateClaimAssessment({
    evidence: [full("at-threshold", "supports")],
    coveragePlan: { expectedSlots: 1, coveredSlots: 1 }
  });
  const below = calculateClaimAssessment({
    evidence: [full("below-threshold", "supports", 0.9999)],
    coveragePlan: { expectedSlots: 1, coveredSlots: 1 }
  });

  assert.equal(accepted.rationale.directionalWeight, 1);
  assert.equal(accepted.direction, "supporting");
  assert.equal(accepted.outcome, "supporting");
  assert.equal(below.direction, "none");
  assert.equal(below.outcome, "insufficient_evidence");
});

test("proposal calculator applies the exact minimum average-quality boundary before outcome selection", () => {
  const withQuality = (id: string, kind: ClaimAssessmentEvidenceInput["kind"], quality: number) => ({
    ...full(id, kind),
    reliability: quality,
    relevance: quality,
    directness: quality,
    recency: quality
  });

  const exact = calculateClaimAssessment({
    evidence: [
      withQuality("s1", "supports", 0.35),
      withQuality("s2", "supports", 0.35),
      withQuality("s3", "supports", 0.35),
      withQuality("s4", "supports", 0.35),
      withQuality("c1", "contradicts", 0.35)
    ],
    coveragePlan: { expectedSlots: 1, coveredSlots: 1 }
  });
  const below = calculateClaimAssessment({
    evidence: [
      withQuality("s1", "supports", 0.3499),
      withQuality("s2", "supports", 0.3499),
      withQuality("s3", "supports", 0.3499),
      withQuality("s4", "supports", 0.3499),
      withQuality("c1", "contradicts", 0.3499)
    ],
    coveragePlan: { expectedSlots: 1, coveredSlots: 1 }
  });

  assert.equal(exact.averageQualityScore, 0.35);
  assert.equal(exact.contradictionLevel, 40);
  assert.equal(exact.outcome, "conflicting_evidence");
  assert.equal(below.averageQualityScore, 0.35);
  assert.equal(below.outcome, "insufficient_evidence");
});

test("proposal calculator records the 40 percent coverage boundary and the separate 50 score gate", () => {
  const atForty = calculateClaimAssessment({
    evidence: [full("e40", "supports")],
    coveragePlan: { expectedSlots: 5, coveredSlots: 2 }
  });
  const belowForty = calculateClaimAssessment({
    evidence: [full("e39", "supports")],
    coveragePlan: { expectedSlots: 100, coveredSlots: 39 }
  });
  const atFifty = calculateClaimAssessment({
    evidence: [full("e50", "supports")],
    coveragePlan: { expectedSlots: 2, coveredSlots: 1 }
  });

  assert.equal(atForty.evidenceCoverageScore, 40);
  assert.equal(atForty.confidenceScore, 40);
  assert.equal(atForty.outcome, "insufficient_evidence");
  assert.equal(belowForty.evidenceCoverageScore, 39);
  assert.equal(belowForty.outcome, "insufficient_evidence");
  assert.equal(atFifty.confidenceScore, 50);
  assert.equal(atFifty.outcome, "supporting");
});

test("proposal calculator applies the exact balanced-separation boundary", () => {
  const exactlyBalanced = calculateClaimAssessment({
    evidence: [
      full("s1", "supports"),
      full("s2", "supports"),
      full("s3", "supports"),
      full("c1", "contradicts"),
      full("c2", "contradicts")
    ],
    coveragePlan: { expectedSlots: 1, coveredSlots: 1 }
  });
  const justAboveBalanced = calculateClaimAssessment({
    evidence: [
      full("s1", "supports"),
      full("s2", "supports"),
      full("s3", "supports"),
      full("s-extra", "supports", 0.01),
      full("c1", "contradicts"),
      full("c2", "contradicts")
    ],
    coveragePlan: { expectedSlots: 1, coveredSlots: 1 }
  });

  assert.equal(exactlyBalanced.rationale.directionalSeparation, 0.2);
  assert.equal(exactlyBalanced.direction, "balanced");
  assert.equal(exactlyBalanced.outcome, "conflicting_evidence");
  assert.equal(justAboveBalanced.rationale.directionalSeparation, 0.2);
  assert.equal(justAboveBalanced.direction, "supporting");
  assert.equal(justAboveBalanced.outcome, "conflicting_evidence");
});

test("proposal calculator applies the exact contradiction threshold boundary", () => {
  const exactlyForty = calculateClaimAssessment({
    evidence: [
      full("s1", "supports"),
      full("s2", "supports"),
      full("s3", "supports"),
      full("s4", "supports"),
      full("c1", "contradicts")
    ],
    coveragePlan: { expectedSlots: 1, coveredSlots: 1 }
  });
  const justBelowForty = calculateClaimAssessment({
    evidence: [
      full("s1", "supports"),
      full("s2", "supports"),
      full("s3", "supports"),
      full("c1", "contradicts", 0.749)
    ],
    coveragePlan: { expectedSlots: 1, coveredSlots: 1 }
  });

  assert.equal(exactlyForty.contradictionLevel, 40);
  assert.equal(exactlyForty.outcome, "conflicting_evidence");
  assert.ok(justBelowForty.contradictionLevel < 40);
  assert.equal(justBelowForty.direction, "supporting");
  assert.equal(justBelowForty.outcome, "supporting");
});

test("proposal calculator keeps contextual-only evidence out of directional weight", () => {
  const result = calculateClaimAssessment({
    evidence: [full("context-only", "contextualizes")],
    coveragePlan: { expectedSlots: 1, coveredSlots: 1 }
  });

  assert.equal(result.contextualWeight, 1);
  assert.equal(result.rationale.directionalWeight, 0);
  assert.equal(result.evidenceCoverageScore, 100);
  assert.equal(result.confidenceScore, 0);
  assert.equal(result.direction, "none");
  assert.equal(result.outcome, "insufficient_evidence");
});

test("proposal calculator keeps contextual evidence separate from directional totals in mixed inputs", () => {
  const result = calculateClaimAssessment({
    evidence: [
      full("support", "supports"),
      full("context", "contextualizes")
    ],
    coveragePlan: { expectedSlots: 1, coveredSlots: 1 }
  });

  assert.equal(result.supportingWeight, 1);
  assert.equal(result.contextualWeight, 1);
  assert.equal(result.rationale.directionalWeight, 1);
  assert.equal(result.confidenceScore, 100);
  assert.equal(result.outcome, "supporting");
});

test("proposal calculator is stable when the same evidence items arrive in a different order", () => {
  const items: ClaimAssessmentEvidenceInput[] = [
    { ...full("s1", "supports", 0.7), relevance: 0.8 },
    { ...full("c1", "contextualizes", 0.6), recency: 0.9 },
    { ...full("d1", "contradicts", 0.4), directness: 0.75 },
    { ...full("s2", "supports", 1), reliability: 0.9 }
  ];
  const coveragePlan = { expectedSlots: 5, coveredSlots: 4 };
  const forward = calculateClaimAssessment({ evidence: items, coveragePlan });
  const reverse = calculateClaimAssessment({ evidence: [...items].reverse(), coveragePlan });

  assert.deepEqual(forward, reverse);
});

test("proposal calculator rejects malformed runtime evidence objects and non-finite factors", () => {
  assert.throws(() => calculateClaimAssessment({
    evidence: [null as unknown as ClaimAssessmentEvidenceInput],
    coveragePlan: { expectedSlots: 1, coveredSlots: 1 }
  }), TypeError);
  assert.throws(() => calculateClaimAssessment({
    evidence: [{ ...full("numeric-id", "supports"), evidenceId: 123 as unknown as string }],
    coveragePlan: { expectedSlots: 1, coveredSlots: 1 }
  }), TypeError);
  assert.throws(() => calculateClaimAssessment({
    evidence: [{ ...full("nan", "supports"), reliability: Number.NaN }],
    coveragePlan: { expectedSlots: 1, coveredSlots: 1 }
  }), /reliability/);
  assert.throws(() => calculateClaimAssessment({
    evidence: [{ ...full("infinity", "supports"), recency: Number.POSITIVE_INFINITY }],
    coveragePlan: { expectedSlots: 1, coveredSlots: 1 }
  }), /recency/);
});

test("proposal calculator rejects fractional and negative coverage inputs", () => {
  assert.throws(() => calculateClaimAssessment({
    evidence: [],
    coveragePlan: { expectedSlots: 1.5, coveredSlots: 1 }
  }), /expectedSlots/);
  assert.throws(() => calculateClaimAssessment({
    evidence: [],
    coveragePlan: { expectedSlots: 2, coveredSlots: -1 }
  }), /coveredSlots/);
});
