import type { FastifyInstance } from "fastify";
import { createAuthenticate } from "../auth/plugin.js";
import type { JwtVerifier } from "../auth/jwt.js";
import { withAuthenticatedUserTransaction } from "../auth/database.js";
import {
  createSourceIndependenceAssertion,
  isSourceIndependenceAssertionForeignKeyViolation,
  SOURCE_INDEPENDENCE_RELATIONSHIPS,
  type CreateSourceIndependenceAssertionInput
} from "../domain/source-independence-assertions.js";
import { InputValidationError } from "../domain/errors.js";
import type { UserTransactionRunner } from "./resources.js";

const UUID_PATTERN = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$";

export async function registerSourceIndependenceAssertionRoutes(
  app: FastifyInstance,
  options: { verifier: JwtVerifier | undefined; withTransaction?: UserTransactionRunner }
): Promise<void> {
  const runTransaction = options.withTransaction ?? withAuthenticatedUserTransaction;
  app.post<{ Body: CreateSourceIndependenceAssertionInput }>(
    "/api/v1/source-independence-assertions",
    {
      preHandler: createAuthenticate(options.verifier),
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["source_a_id", "source_b_id", "relationship", "rationale", "methodology_version"],
          properties: {
            source_a_id: { type: "string", pattern: UUID_PATTERN },
            source_b_id: { type: "string", pattern: UUID_PATTERN },
            relationship: { type: "string", enum: [...SOURCE_INDEPENDENCE_RELATIONSHIPS] },
            rationale: { type: "string", minLength: 10, maxLength: 5000 },
            methodology_version: { type: "string", minLength: 1, maxLength: 100 }
          }
        }
      }
    },
    async (request, reply) => {
      try {
        const item = await runTransaction(request, (tx) =>
          createSourceIndependenceAssertion(tx, request.body)
        );
        return reply.code(201).send({ item });
      } catch (error) {
        if (error instanceof InputValidationError) {
          return reply.code(400).send({ error: "invalid_source_independence_assertion_input" });
        }
        if (isSourceIndependenceAssertionForeignKeyViolation(error)) {
          return reply.code(409).send({ error: "source_not_found" });
        }
        return reply.code(503).send({ error: "source_independence_assertion_creation_unavailable" });
      }
    }
  );
}
