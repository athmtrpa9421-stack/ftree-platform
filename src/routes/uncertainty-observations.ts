import type { FastifyInstance } from "fastify";
import { createAuthenticate } from "../auth/plugin.js";
import type { JwtVerifier } from "../auth/jwt.js";
import { withAuthenticatedUserTransaction } from "../auth/database.js";
import {
  createUncertaintyObservation,
  isUncertaintyObservationForeignKeyViolation,
  UNCERTAINTY_OBSERVATION_TYPES,
  type CreateUncertaintyObservationInput
} from "../domain/uncertainty-observations.js";
import { InputValidationError } from "../domain/errors.js";
import type { UserTransactionRunner } from "./resources.js";

const UUID_PATTERN = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$";

export async function registerUncertaintyObservationRoutes(
  app: FastifyInstance,
  options: { verifier: JwtVerifier | undefined; withTransaction?: UserTransactionRunner }
): Promise<void> {
  const runTransaction = options.withTransaction ?? withAuthenticatedUserTransaction;
  app.post<{ Body: CreateUncertaintyObservationInput }>("/api/v1/uncertainty-observations", {
    preHandler: createAuthenticate(options.verifier),
    schema: {
      body: {
        type: "object",
        additionalProperties: false,
        required: ["claim_id", "observation_type", "severity", "description"],
        properties: {
          claim_id: { type: "string", pattern: UUID_PATTERN },
          observation_type: { type: "string", enum: [...UNCERTAINTY_OBSERVATION_TYPES] },
          severity: { type: "number", minimum: 0, maximum: 1 },
          description: { type: "string", minLength: 10, maxLength: 5000 }
        }
      }
    }
  }, async (request, reply) => {
    try {
      const item = await runTransaction(request, (tx) =>
        createUncertaintyObservation(tx, request.body)
      );
      return reply.code(201).send({ item });
    } catch (error) {
      if (error instanceof InputValidationError) {
        return reply.code(400).send({ error: "invalid_uncertainty_observation_input" });
      }
      if (isUncertaintyObservationForeignKeyViolation(error)) {
        return reply.code(409).send({ error: "claim_not_found" });
      }
      return reply.code(503).send({ error: "uncertainty_observation_creation_unavailable" });
    }
  });
}
