import type { FastifyInstance, FastifyRequest } from "fastify";
import { createAuthenticate } from "../auth/plugin.js";
import { isValidUserUuid, type JwtVerifier } from "../auth/jwt.js";
import {
  countOwned,
  findOwnedById,
  listGraphRelationshipRules,
  listOwned,
  type TenantTable
} from "../db/repositories.js";
import type { UserTransaction } from "../db/tenant.js";
import { withAuthenticatedUserTransaction } from "../auth/database.js";

export type UserTransactionRunner = <T>(
  request: FastifyRequest,
  work: (tx: UserTransaction) => Promise<T>
) => Promise<T>;

export const RESOURCE_TABLES: Record<string, TenantTable> = {
  "architecture-decisions": "architecture_decisions",
  "claim-assessment-evidence": "claim_assessment_evidence",
  "claim-assessments": "claim_assessments",
  "claim-contradictions": "claim_contradictions",
  "claim-governance-events": "claim_governance_events",
  "claim-governance-evidence": "claim_governance_evidence",
  "contradiction-evidence": "contradiction_evidence",
  "decision-claim-links": "decision_claim_links",
  "decision-contradiction-links": "decision_contradiction_links",
  "decision-events": "decision_events",
  "decision-evidence-links": "decision_evidence_links",
  "decision-uncertainty-links": "decision_uncertainty_links",
  domains: "domains",
  "evidence-provenance-snapshots": "evidence_provenance_snapshots",
  "evidence-records": "evidence_records",
  "experiment-runs": "experiment_runs",
  experiments: "experiments",
  "graph-edge-history": "graph_edge_history",
  "graph-edges": "graph_edges",
  "graph-nodes": "graph_nodes",
  "research-source-versions": "research_source_versions",
  "research-sources": "research_sources",
  "source-independence-assertions": "source_independence_assertions",
  "source-reliability-assessments": "source_reliability_assessments",
  "technical-claims": "technical_claims",
  technologies: "technologies",
  "uncertainty-observation-evidence": "uncertainty_observation_evidence",
  "uncertainty-observations": "uncertainty_observations"
};

function parsePageValue(value: string | undefined, fallback: number): number | null {
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export async function registerResourceRoutes(
  app: FastifyInstance,
  options: {
    verifier: JwtVerifier | undefined;
    withTransaction?: UserTransactionRunner;
  }
): Promise<void> {
  const runTransaction = options.withTransaction ?? withAuthenticatedUserTransaction;
  const preHandler = createAuthenticate(options.verifier);

  app.get<{
    Params: { resource: string };
    Querystring: { limit?: string; offset?: string };
  }>("/api/v1/resources/:resource", { preHandler }, async (request, reply) => {
    const table = RESOURCE_TABLES[request.params.resource];
    if (!table) return reply.code(404).send({ error: "resource_not_found" });

    const limit = parsePageValue(request.query.limit, 25);
    const offset = parsePageValue(request.query.offset, 0);
    if (limit === null || limit < 1 || offset === null || offset > 10_000) {
      return reply.code(400).send({ error: "invalid_pagination" });
    }

    try {
      return await runTransaction(request, async (tx) => {
        const items = await listOwned(tx, table, { limit, offset });
        const total = await countOwned(tx, table);
        return {
          items,
          pagination: {
            limit: Math.min(limit, 100),
            offset,
            total,
            hasMore: offset + items.length < total
          }
        };
      });
    } catch {
      return reply.code(503).send({ error: "database_unavailable" });
    }
  });

  app.get<{
    Params: { resource: string; id: string };
  }>("/api/v1/resources/:resource/:id", { preHandler }, async (request, reply) => {
    const table = RESOURCE_TABLES[request.params.resource];
    if (!table) return reply.code(404).send({ error: "resource_not_found" });
    if (!isValidUserUuid(request.params.id)) {
      return reply.code(400).send({ error: "invalid_resource_id" });
    }

    try {
      const item = await runTransaction(request, (tx) =>
        findOwnedById(tx, table, request.params.id)
      );
      if (!item) return reply.code(404).send({ error: "resource_not_found" });
      return { item };
    } catch {
      return reply.code(503).send({ error: "database_unavailable" });
    }
  });

  app.get<{
    Querystring: { includeInactive?: string };
  }>("/api/v1/graph/relationship-rules", { preHandler }, async (request, reply) => {
    const includeInactive = request.query.includeInactive ?? "false";
    if (includeInactive !== "true" && includeInactive !== "false") {
      return reply.code(400).send({ error: "invalid_include_inactive" });
    }
    try {
      const items = await runTransaction(request, (tx) =>
        listGraphRelationshipRules(tx, { includeInactive: includeInactive === "true" })
      );
      return { items };
    } catch {
      return reply.code(503).send({ error: "database_unavailable" });
    }
  });
}
