import type { FastifyInstance } from "fastify";
import { createAuthenticate } from "../auth/plugin.js";
import { isValidUserUuid, type JwtVerifier } from "../auth/jwt.js";
import { withAuthenticatedUserTransaction } from "../auth/database.js";
import type { UserTransactionRunner } from "./resources.js";

export interface CreateGraphEdgeInput {
  source_node_id: string;
  target_node_id: string;
  relationship_type: string;
  rationale?: string | null;
  confidence?: number | null;
  valid_from?: string;
  valid_until?: string | null;
}

function databaseCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/.test(value)
    && Number.isFinite(Date.parse(value));
}

export async function registerGraphEdgeRoutes(
  app: FastifyInstance,
  options: { verifier: JwtVerifier | undefined; withTransaction?: UserTransactionRunner }
): Promise<void> {
  const runTransaction = options.withTransaction ?? withAuthenticatedUserTransaction;

  app.post<{ Body: CreateGraphEdgeInput }>(
    "/api/v1/graph-edges",
    {
      preHandler: createAuthenticate(options.verifier),
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["source_node_id", "target_node_id", "relationship_type"],
          properties: {
            source_node_id: { type: "string", pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$" },
            target_node_id: { type: "string", pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$" },
            relationship_type: { type: "string", minLength: 1, maxLength: 80 },
            rationale: { anyOf: [{ type: "string", maxLength: 4000 }, { type: "null" }] },
            confidence: { anyOf: [{ type: "number", minimum: 0, maximum: 1 }, { type: "null" }] },
            valid_from: { type: "string", minLength: 20, maxLength: 40 },
            valid_until: { anyOf: [{ type: "string", minLength: 20, maxLength: 40 }, { type: "null" }] }
          }
        }
      }
    },
    async (request, reply) => {
      const input = request.body;
      if (
        !isValidUserUuid(input.source_node_id) ||
        !isValidUserUuid(input.target_node_id) ||
        input.source_node_id === input.target_node_id
      ) {
        return reply.code(400).send({ error: "invalid_graph_edge_nodes" });
      }
      if (input.valid_from !== undefined && !isIsoDate(input.valid_from)) {
        return reply.code(400).send({ error: "invalid_graph_edge_valid_from" });
      }
      if (input.valid_until !== undefined && input.valid_until !== null && !isIsoDate(input.valid_until)) {
        return reply.code(400).send({ error: "invalid_graph_edge_valid_until" });
      }
      const effectiveValidFrom = input.valid_from === undefined
        ? Date.now()
        : Date.parse(input.valid_from);
      if (
        input.valid_until &&
        Date.parse(input.valid_until) <= effectiveValidFrom
      ) {
        return reply.code(400).send({ error: "invalid_graph_edge_validity_window" });
      }

      try {
        const item = await runTransaction(request, async (tx) => {
          const result = await tx.query(
            `INSERT INTO public.graph_edges
              (user_id, source_node_id, target_node_id, relationship_type,
               rationale, confidence, valid_from, valid_until)
             VALUES ($1, $2, $3, $4, $5, $6,
                     COALESCE($7::timestamptz, now()), $8::timestamptz)
             RETURNING *`,
            [
              tx.userId,
              input.source_node_id,
              input.target_node_id,
              input.relationship_type,
              input.rationale ?? null,
              input.confidence ?? null,
              input.valid_from ?? null,
              input.valid_until ?? null
            ]
          );
          return result.rows[0] ?? null;
        });
        if (!item) return reply.code(503).send({ error: "graph_edge_creation_unavailable" });
        return reply.code(201).send({ item });
      } catch (error) {
        const code = databaseCode(error);
        if (code === "23503" || code === "P0002") {
          return reply.code(404).send({ error: "graph_edge_node_not_found" });
        }
        if (code === "23514" || code === "22023") {
          return reply.code(400).send({ error: "invalid_graph_edge_relationship_or_constraints" });
        }
        if (code === "23505") {
          return reply.code(409).send({ error: "graph_edge_conflict" });
        }
        if (code === "42501") {
          return reply.code(403).send({ error: "graph_edge_write_forbidden" });
        }
        return reply.code(503).send({ error: "graph_edge_creation_unavailable" });
      }
    }
  );
}
