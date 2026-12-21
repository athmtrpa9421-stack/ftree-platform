import type { FastifyInstance } from "fastify";
import { createAuthenticate } from "../auth/plugin.js";
import type { JwtVerifier } from "../auth/jwt.js";
import { withAuthenticatedUserTransaction } from "../auth/database.js";
import {
  createEvidenceProvenanceSnapshot,
  isEvidenceProvenanceSnapshotForeignKeyViolation,
  type CreateEvidenceProvenanceSnapshotInput
} from "../domain/evidence-provenance-snapshots.js";
import { InputValidationError } from "../domain/errors.js";
import type { UserTransactionRunner } from "./resources.js";

const UUID_PATTERN = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$";

export async function registerEvidenceProvenanceSnapshotRoutes(
  app: FastifyInstance,
  options: { verifier: JwtVerifier | undefined; withTransaction?: UserTransactionRunner }
): Promise<void> {
  const runTransaction = options.withTransaction ?? withAuthenticatedUserTransaction;

  app.post<{ Body: CreateEvidenceProvenanceSnapshotInput }>(
    "/api/v1/evidence-provenance-snapshots",
    {
      preHandler: createAuthenticate(options.verifier),
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["evidence_id"],
          properties: {
            evidence_id: { type: "string", pattern: UUID_PATTERN }
          }
        }
      }
    },
    async (request, reply) => {
      try {
        const item = await runTransaction(request, (tx) =>
          createEvidenceProvenanceSnapshot(tx, request.body)
        );
        if (!item) return reply.code(409).send({ error: "evidence_or_source_not_found" });
        return reply.code(201).send({ item });
      } catch (error) {
        if (error instanceof InputValidationError) {
          return reply.code(400).send({ error: "invalid_evidence_provenance_snapshot_input" });
        }
        if (isEvidenceProvenanceSnapshotForeignKeyViolation(error)) {
          return reply.code(409).send({ error: "evidence_or_source_not_found" });
        }
        return reply.code(503).send({ error: "evidence_provenance_snapshot_creation_unavailable" });
      }
    }
  );
}
