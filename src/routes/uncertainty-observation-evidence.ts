import type { FastifyInstance } from "fastify";
import { createAuthenticate } from "../auth/plugin.js";
import type { JwtVerifier } from "../auth/jwt.js";
import { withAuthenticatedUserTransaction } from "../auth/database.js";
import {
  createUncertaintyObservationEvidence,
  isUncertaintyObservationEvidenceForeignKeyViolation,
  isUncertaintyObservationEvidenceUniqueViolation,
  type CreateUncertaintyObservationEvidenceInput
} from "../domain/uncertainty-observation-evidence.js";
import { InputValidationError } from "../domain/errors.js";
import type { UserTransactionRunner } from "./resources.js";

const UUID_PATTERN = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$";

export async function registerUncertaintyObservationEvidenceRoutes(
  app: FastifyInstance,
  options: { verifier: JwtVerifier | undefined; withTransaction?: UserTransactionRunner }
): Promise<void> {
  const runTransaction = options.withTransaction ?? withAuthenticatedUserTransaction;

  app.post<{ Body: CreateUncertaintyObservationEvidenceInput }>(
    "/api/v1/uncertainty-observation-evidence",
    {
      preHandler: createAuthenticate(options.verifier),
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["observation_id", "evidence_id"],
          properties: {
            observation_id: { type: "string", pattern: UUID_PATTERN },
            evidence_id: { type: "string", pattern: UUID_PATTERN }
          }
        }
      }
    },
    async (request, reply) => {
      try {
        const item = await runTransaction(request, (tx) =>
          createUncertaintyObservationEvidence(tx, request.body)
        );
        if (!item) {
          return reply.code(409).send({ error: "observation_or_evidence_not_found_or_claim_mismatch" });
        }
        return reply.code(201).send({ item });
      } catch (error) {
        if (error instanceof InputValidationError) {
          return reply.code(400).send({ error: "invalid_uncertainty_observation_evidence_input" });
        }
        if (isUncertaintyObservationEvidenceForeignKeyViolation(error)) {
          return reply.code(409).send({ error: "observation_or_evidence_not_found" });
        }
        if (isUncertaintyObservationEvidenceUniqueViolation(error)) {
          return reply.code(409).send({ error: "observation_evidence_link_exists" });
        }
        return reply.code(503).send({ error: "uncertainty_observation_evidence_creation_unavailable" });
      }
    }
  );
}
