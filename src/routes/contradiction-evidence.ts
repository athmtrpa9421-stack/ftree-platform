import type { FastifyInstance } from "fastify";
import { createAuthenticate } from "../auth/plugin.js";
import type { JwtVerifier } from "../auth/jwt.js";
import { withAuthenticatedUserTransaction } from "../auth/database.js";
import {
  createContradictionEvidence,
  isContradictionEvidenceForeignKeyViolation,
  isContradictionEvidenceUniqueViolation,
  type CreateContradictionEvidenceInput
} from "../domain/contradiction-evidence.js";
import { InputValidationError } from "../domain/errors.js";
import type { UserTransactionRunner } from "./resources.js";

const UUID_PATTERN = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$";

export async function registerContradictionEvidenceRoutes(
  app: FastifyInstance,
  options: { verifier: JwtVerifier | undefined; withTransaction?: UserTransactionRunner }
): Promise<void> {
  const runTransaction = options.withTransaction ?? withAuthenticatedUserTransaction;
  app.post<{ Body: CreateContradictionEvidenceInput }>(
    "/api/v1/contradiction-evidence",
    {
      preHandler: createAuthenticate(options.verifier),
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["contradiction_id", "evidence_id"],
          properties: {
            contradiction_id: { type: "string", pattern: UUID_PATTERN },
            evidence_id: { type: "string", pattern: UUID_PATTERN }
          }
        }
      }
    },
    async (request, reply) => {
      try {
        const item = await runTransaction(request, (tx) =>
          createContradictionEvidence(tx, request.body)
        );
        if (!item) return reply.code(409).send({ error: "contradiction_or_matching_evidence_not_found" });
        return reply.code(201).send({ item });
      } catch (error) {
        if (error instanceof InputValidationError) {
          return reply.code(400).send({ error: "invalid_contradiction_evidence_input" });
        }
        if (isContradictionEvidenceForeignKeyViolation(error)) {
          return reply.code(409).send({ error: "contradiction_or_evidence_not_found" });
        }
        if (isContradictionEvidenceUniqueViolation(error)) {
          return reply.code(409).send({ error: "contradiction_evidence_already_linked" });
        }
        return reply.code(503).send({ error: "contradiction_evidence_creation_unavailable" });
      }
    }
  );
}
