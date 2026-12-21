import type { FastifyInstance } from "fastify";
import { createAuthenticate } from "../auth/plugin.js";
import type { JwtVerifier } from "../auth/jwt.js";
import { withAuthenticatedUserTransaction } from "../auth/database.js";
import {
  CLAIM_STATUSES,
  DECISION_STATUSES,
  EXPERIMENT_STATUSES,
  createArchitectureDecision,
  createExperiment,
  createTechnicalClaim,
  isForeignKeyViolation,
  type CreateArchitectureDecisionInput,
  type CreateExperimentInput,
  type CreateTechnicalClaimInput
} from "../domain/core-entities.js";
import { InputValidationError } from "../domain/errors.js";
import type { UserTransactionRunner } from "./resources.js";

const UUID_SCHEMA = {
  anyOf: [
    { type: "string", pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$" },
    { type: "null" }
  ]
};

export async function registerCoreEntityRoutes(
  app: FastifyInstance,
  options: {
    verifier: JwtVerifier | undefined;
    withTransaction?: UserTransactionRunner;
  }
): Promise<void> {
  const runTransaction = options.withTransaction ?? withAuthenticatedUserTransaction;
  const preHandler = createAuthenticate(options.verifier);

  app.post<{ Body: CreateTechnicalClaimInput }>(
    "/api/v1/technical-claims",
    {
      preHandler,
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["statement"],
          properties: {
            technology_id: UUID_SCHEMA,
            statement: { type: "string", minLength: 1, maxLength: 5000 },
            claim_status: { type: "string", enum: [...CLAIM_STATUSES] },
            limitations: { type: ["string", "null"], maxLength: 4000 }
          }
        }
      }
    },
    async (request, reply) => {
      try {
        const item = await runTransaction(request, (tx) => createTechnicalClaim(tx, request.body));
        return reply.code(201).send({ item });
      } catch (error) {
        if (error instanceof InputValidationError) return reply.code(400).send({ error: "invalid_claim_input" });
        if (isForeignKeyViolation(error)) return reply.code(409).send({ error: "claim_technology_not_found" });
        return reply.code(503).send({ error: "claim_creation_unavailable" });
      }
    }
  );

  app.post<{ Body: CreateArchitectureDecisionInput }>(
    "/api/v1/architecture-decisions",
    {
      preHandler,
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["title", "context", "decision"],
          properties: {
            title: { type: "string", minLength: 1, maxLength: 240 },
            status: { type: "string", enum: [...DECISION_STATUSES] },
            context: { type: "string", minLength: 1, maxLength: 5000 },
            decision: { type: "string", minLength: 1, maxLength: 5000 },
            consequences: { type: ["string", "null"], maxLength: 5000 },
            decided_at: { type: ["string", "null"], maxLength: 64 },
            supersedes_decision_id: UUID_SCHEMA
          }
        }
      }
    },
    async (request, reply) => {
      try {
        const item = await runTransaction(request, (tx) => createArchitectureDecision(tx, request.body));
        return reply.code(201).send({ item });
      } catch (error) {
        if (error instanceof InputValidationError) return reply.code(400).send({ error: "invalid_decision_input" });
        if (isForeignKeyViolation(error)) return reply.code(409).send({ error: "superseded_decision_not_found" });
        return reply.code(503).send({ error: "decision_creation_unavailable" });
      }
    }
  );

  app.post<{ Body: CreateExperimentInput }>(
    "/api/v1/experiments",
    {
      preHandler,
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["title"],
          properties: {
            technology_id: UUID_SCHEMA,
            title: { type: "string", minLength: 1, maxLength: 240 },
            hypothesis: { type: ["string", "null"], maxLength: 5000 },
            method: { type: ["string", "null"], maxLength: 5000 },
            protocol: { type: ["string", "null"], maxLength: 5000 },
            status: { type: "string", enum: [...EXPERIMENT_STATUSES] }
          }
        }
      }
    },
    async (request, reply) => {
      try {
        const item = await runTransaction(request, (tx) => createExperiment(tx, request.body));
        return reply.code(201).send({ item });
      } catch (error) {
        if (error instanceof InputValidationError) return reply.code(400).send({ error: "invalid_experiment_input" });
        if (isForeignKeyViolation(error)) return reply.code(409).send({ error: "experiment_technology_not_found" });
        return reply.code(503).send({ error: "experiment_creation_unavailable" });
      }
    }
  );
}
