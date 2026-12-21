import type { FastifyInstance } from "fastify";
import { createAuthenticate } from "../auth/plugin.js";
import type { JwtVerifier } from "../auth/jwt.js";
import { withAuthenticatedUserTransaction } from "../auth/database.js";
import {
  createTechnology,
  TECHNOLOGY_LIFECYCLE_STATUSES,
  type CreateTechnologyInput
} from "../domain/technologies.js";
import { InputValidationError } from "../domain/errors.js";
import type { UserTransactionRunner } from "./resources.js";

function hasDatabaseCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null &&
    "code" in error && (error as { code?: unknown }).code === code;
}

export async function registerTechnologyRoutes(
  app: FastifyInstance,
  options: {
    verifier: JwtVerifier | undefined;
    withTransaction?: UserTransactionRunner;
  }
): Promise<void> {
  const runTransaction = options.withTransaction ?? withAuthenticatedUserTransaction;

  app.post<{ Body: CreateTechnologyInput }>(
    "/api/v1/technologies",
    {
      preHandler: createAuthenticate(options.verifier),
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["name"],
          properties: {
            domain_id: {
              anyOf: [
                { type: "string", pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$" },
                { type: "null" }
              ]
            },
            name: { type: "string", minLength: 1, maxLength: 160 },
            description: { type: ["string", "null"], maxLength: 4000 },
            lifecycle_status: { type: "string", enum: [...TECHNOLOGY_LIFECYCLE_STATUSES] }
          }
        }
      }
    },
    async (request, reply) => {
      try {
        const item = await runTransaction(request, (tx) =>
          createTechnology(tx, request.body)
        );
        return reply.code(201).send({ item });
      } catch (error) {
        if (error instanceof InputValidationError) {
          return reply.code(400).send({ error: "invalid_technology_input" });
        }
        if (hasDatabaseCode(error, "23503")) {
          return reply.code(409).send({ error: "technology_domain_not_found" });
        }
        return reply.code(503).send({ error: "technology_creation_unavailable" });
      }
    }
  );
}
