import type { FastifyInstance } from "fastify";
import { createAuthenticate } from "../auth/plugin.js";
import type { JwtVerifier } from "../auth/jwt.js";
import { withAuthenticatedUserTransaction } from "../auth/database.js";
import {
  createResearchSourceVersion,
  isResearchSourceVersionForeignKeyViolation,
  isResearchSourceVersionUniqueViolation,
  type CreateResearchSourceVersionInput
} from "../domain/research-source-versions.js";
import { InputValidationError } from "../domain/errors.js";
import type { UserTransactionRunner } from "./resources.js";

const UUID_PATTERN = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$";

export async function registerResearchSourceVersionRoutes(
  app: FastifyInstance,
  options: { verifier: JwtVerifier | undefined; withTransaction?: UserTransactionRunner }
): Promise<void> {
  const runTransaction = options.withTransaction ?? withAuthenticatedUserTransaction;
  app.post<{ Body: CreateResearchSourceVersionInput }>(
    "/api/v1/research-source-versions",
    {
      preHandler: createAuthenticate(options.verifier),
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["source_id"],
          properties: {
            source_id: { type: "string", pattern: UUID_PATTERN }
          }
        }
      }
    },
    async (request, reply) => {
      try {
        const item = await runTransaction(request, (tx) =>
          createResearchSourceVersion(tx, request.body)
        );
        if (!item) return reply.code(409).send({ error: "source_not_found" });
        return reply.code(201).send({ item });
      } catch (error) {
        if (error instanceof InputValidationError) {
          return reply.code(400).send({ error: "invalid_research_source_version_input" });
        }
        if (isResearchSourceVersionForeignKeyViolation(error)) {
          return reply.code(409).send({ error: "source_not_found" });
        }
        if (isResearchSourceVersionUniqueViolation(error)) {
          return reply.code(409).send({ error: "source_version_conflict_retry" });
        }
        return reply.code(503).send({ error: "research_source_version_creation_unavailable" });
      }
    }
  );
}
