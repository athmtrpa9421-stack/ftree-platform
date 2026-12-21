/** Public-table inventory captured from the local FTREE catalog in a read-only transaction. */
export const FTREE_TABLES = [
  "architecture_decisions",
  "claim_assessment_evidence",
  "claim_assessments",
  "claim_contradictions",
  "claim_governance_events",
  "claim_governance_evidence",
  "contradiction_evidence",
  "decision_claim_links",
  "decision_contradiction_links",
  "decision_events",
  "decision_evidence_links",
  "decision_uncertainty_links",
  "domains",
  "evidence_provenance_snapshots",
  "evidence_records",
  "experiment_runs",
  "experiments",
  "graph_edge_history",
  "graph_edges",
  "graph_nodes",
  "graph_relationship_rules",
  "research_source_versions",
  "research_sources",
  "source_independence_assertions",
  "source_reliability_assessments",
  "technical_claims",
  "technologies",
  "uncertainty_observation_evidence",
  "uncertainty_observations"
] as const;

export type FtreeTable = (typeof FTREE_TABLES)[number];

/** RLS-protected shared reference data; it has no user_id column. */
export const SHARED_READ_ONLY_TABLES = ["graph_relationship_rules"] as const;

/** RLS-protected tenant tables with a user_id ownership boundary. */
export const TENANT_TABLES = FTREE_TABLES.filter(
  (table) => !SHARED_READ_ONLY_TABLES.includes(table as (typeof SHARED_READ_ONLY_TABLES)[number])
) as Exclude<FtreeTable, (typeof SHARED_READ_ONLY_TABLES)[number]>[];

/** Tables whose authenticated RLS policies allow SELECT and INSERT, but not UPDATE/DELETE. */
export const AUTHENTICATED_APPEND_ONLY_TABLES = [
  "claim_assessment_evidence",
  "claim_assessments",
  "claim_contradictions",
  "claim_governance_events",
  "claim_governance_evidence",
  "contradiction_evidence",
  "decision_claim_links",
  "decision_contradiction_links",
  "decision_events",
  "decision_evidence_links",
  "decision_uncertainty_links",
  "evidence_provenance_snapshots",
  "research_source_versions",
  "source_independence_assertions",
  "source_reliability_assessments",
  "uncertainty_observation_evidence",
  "uncertainty_observations"
] as const;

/** History rows are written under a separate ftree_history_writer policy, not by authenticated. */
export const RESTRICTED_WRITER_TABLES = ["graph_edge_history"] as const;
