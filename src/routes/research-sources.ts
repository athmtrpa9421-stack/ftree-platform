import type { FastifyInstance } from "fastify";
import { createAuthenticate } from "../auth/plugin.js";
import type { JwtVerifier } from "../auth/jwt.js";
import { withAuthenticatedUserTransaction } from "../auth/database.js";
import {
  createResearchSource,
  RESEARCH_SOURCE_TYPES,
  type CreateResearchSourceInput
} from "../domain/research-sources.js";
import { InputValidationError } from "../domain/errors.js";
import type { UserTransactionRunner } from "./resources.js";

export async function registerResearchSourceRoutes(
  app: FastifyInstance,
  options: {
    verifier: JwtVerifier | undefined;
    withTransaction?: UserTransactionRunner;
  }
): Promise<void> {
  const runTransaction = options.withTransaction ?? withAuthenticatedUserTransaction;

  app.post<{ Body: CreateResearchSourceInput }>(
    "/api/v1/research-sources",
    {
      preHandler: createAuthenticate(options.verifier),
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["source_type", "title"],
          properties: {
            source_type: { type: "string", enum: [...RESEARCH_SOURCE_TYPES] },
            title: { type: "string", minLength: 1, maxLength: 300 },
            publisher: { type: ["string", "null"], maxLength: 160 },
            source_url: { type: ["string", "null"], maxLength: 2048 },
            version_label: { type: ["string", "null"], maxLength: 120 },
            published_at: { type: ["string", "null"], maxLength: 64 },
            accessed_at: { type: ["string", "null"], maxLength: 64 },
            content_hash: { type: ["string", "null"], maxLength: 256 },
            metadata: { type: "object", additionalProperties: true }
          }
        }
      }
    },
    async (request, reply) => {
      try {
        const item = await runTransaction(request, (tx) =>
          createResearchSource(tx, request.body)
        );
        return reply.code(201).send({ item });
      } catch (error) {
        if (error instanceof InputValidationError) {
          return reply.code(400).send({ error: "invalid_research_source_input" });
        }
        return reply.code(503).send({ error: "research_source_creation_unavailable" });
      }
    }
  );
}
