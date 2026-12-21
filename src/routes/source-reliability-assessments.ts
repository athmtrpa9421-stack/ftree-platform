import type { FastifyInstance } from "fastify";
import { createAuthenticate } from "../auth/plugin.js";
import type { JwtVerifier } from "../auth/jwt.js";
import { withAuthenticatedUserTransaction } from "../auth/database.js";
import {
  createSourceReliabilityAssessment,
  isSourceReliabilityAssessmentForeignKeyViolation,
  type CreateSourceReliabilityAssessmentInput
} from "../domain/source-reliability-assessments.js";
import { InputValidationError } from "../domain/errors.js";
import type { UserTransactionRunner } from "./resources.js";

const UUID_PATTERN = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$";

export async function registerSourceReliabilityAssessmentRoutes(
  app: FastifyInstance,
  options: { verifier: JwtVerifier | undefined; withTransaction?: UserTransactionRunner }
): Promise<void> {
  const runTransaction = options.withTransaction ?? withAuthenticatedUserTransaction;

  app.post<{ Body: CreateSourceReliabilityAssessmentInput }>(
    "/api/v1/source-reliability-assessments",
    {
      preHandler: createAuthenticate(options.verifier),
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["source_id", "reliability_score", "rationale", "methodology_version"],
          properties: {
            source_id: { type: "string", pattern: UUID_PATTERN },
            reliability_score: { type: "number", minimum: 0, maximum: 1 },
            rationale: { type: "string", minLength: 10, maxLength: 5000 },
            methodology_version: { type: "string", minLength: 1, maxLength: 100 },
            assessment_basis: { type: "object", maxProperties: 100 }
          }
        }
      }
    },
    async (request, reply) => {
      try {
        const item = await runTransaction(request, (tx) =>
          createSourceReliabilityAssessment(tx, request.body)
        );
        return reply.code(201).send({ item });
      } catch (error) {
        if (error instanceof InputValidationError) {
          return reply.code(400).send({ error: "invalid_source_reliability_assessment_input" });
        }
        if (isSourceReliabilityAssessmentForeignKeyViolation(error)) {
          return reply.code(409).send({ error: "source_not_found" });
        }
        return reply.code(503).send({ error: "source_reliability_assessment_creation_unavailable" });
      }
    }
  );
}
