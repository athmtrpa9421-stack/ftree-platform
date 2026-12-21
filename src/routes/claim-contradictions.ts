import type { FastifyInstance } from "fastify";
import { createAuthenticate } from "../auth/plugin.js";
import type { JwtVerifier } from "../auth/jwt.js";
import { withAuthenticatedUserTransaction } from "../auth/database.js";
import {
  createClaimContradiction,
  isClaimContradictionForeignKeyViolation,
  CONTRADICTION_TYPES,
  type CreateClaimContradictionInput
} from "../domain/claim-contradictions.js";
import { InputValidationError } from "../domain/errors.js";
import type { UserTransactionRunner } from "./resources.js";

const UUID_PATTERN = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$";

export async function registerClaimContradictionRoutes(
  app: FastifyInstance,
  options: { verifier: JwtVerifier | undefined; withTransaction?: UserTransactionRunner }
): Promise<void> {
  const runTransaction = options.withTransaction ?? withAuthenticatedUserTransaction;
  app.post<{ Body: CreateClaimContradictionInput }>(
    "/api/v1/claim-contradictions",
    {
      preHandler: createAuthenticate(options.verifier),
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["claim_a_id", "claim_b_id", "contradiction_type", "severity", "description"],
          properties: {
            claim_a_id: { type: "string", pattern: UUID_PATTERN },
            claim_b_id: { type: "string", pattern: UUID_PATTERN },
            contradiction_type: { type: "string", enum: [...CONTRADICTION_TYPES] },
            severity: { type: "number", minimum: 0, maximum: 1 },
            description: { type: "string", minLength: 10, maxLength: 5000 }
          }
        }
      }
    },
    async (request, reply) => {
      try {
        const item = await runTransaction(request, (tx) =>
          createClaimContradiction(tx, request.body)
        );
        return reply.code(201).send({ item });
      } catch (error) {
        if (error instanceof InputValidationError) {
          return reply.code(400).send({ error: "invalid_claim_contradiction_input" });
        }
        if (isClaimContradictionForeignKeyViolation(error)) {
          return reply.code(409).send({ error: "claim_not_found" });
        }
        return reply.code(503).send({ error: "claim_contradiction_creation_unavailable" });
      }
    }
  );
}
