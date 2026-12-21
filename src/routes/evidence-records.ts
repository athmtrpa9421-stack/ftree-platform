import type { FastifyInstance } from "fastify";
import { createAuthenticate } from "../auth/plugin.js";
import type { JwtVerifier } from "../auth/jwt.js";
import { withAuthenticatedUserTransaction } from "../auth/database.js";
import {
  createEvidenceRecord,
  EVIDENCE_KINDS,
  type CreateEvidenceRecordInput
} from "../domain/evidence-records.js";
import { InputValidationError } from "../domain/errors.js";
import type { UserTransactionRunner } from "./resources.js";

const UUID_PATTERN = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$";

function isForeignKeyViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null &&
    "code" in error && (error as { code?: unknown }).code === "23503";
}

export async function registerEvidenceRecordRoutes(
  app: FastifyInstance,
  options: {
    verifier: JwtVerifier | undefined;
    withTransaction?: UserTransactionRunner;
  }
): Promise<void> {
  const runTransaction = options.withTransaction ?? withAuthenticatedUserTransaction;

  app.post<{ Body: CreateEvidenceRecordInput }>(
    "/api/v1/evidence-records",
    {
      preHandler: createAuthenticate(options.verifier),
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["claim_id", "source_id", "evidence_kind"],
          properties: {
            claim_id: { type: "string", pattern: UUID_PATTERN },
            source_id: { type: "string", pattern: UUID_PATTERN },
            evidence_kind: { type: "string", enum: [...EVIDENCE_KINDS] },
            excerpt: { type: ["string", "null"] },
            locator: { type: ["string", "null"] },
            assessment_notes: { type: ["string", "null"] },
            collected_at: { type: ["string", "null"], maxLength: 64 }
          }
        }
      }
    },
    async (request, reply) => {
      try {
        const item = await runTransaction(request, (tx) =>
          createEvidenceRecord(tx, request.body)
        );
        return reply.code(201).send({ item });
      } catch (error) {
        if (error instanceof InputValidationError) {
          return reply.code(400).send({ error: "invalid_evidence_record_input" });
        }
        if (isForeignKeyViolation(error)) {
          return reply.code(409).send({ error: "evidence_parent_not_found" });
        }
        return reply.code(503).send({ error: "evidence_record_creation_unavailable" });
      }
    }
  );
}
