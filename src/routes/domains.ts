import type { FastifyInstance } from "fastify";
import { createAuthenticate } from "../auth/plugin.js";
import type { JwtVerifier } from "../auth/jwt.js";
import { withAuthenticatedUserTransaction } from "../auth/database.js";
import { createDomain, isUniqueViolation, type CreateDomainInput } from "../domain/domains.js";
import { InputValidationError } from "../domain/errors.js";
import type { UserTransactionRunner } from "./resources.js";

export async function registerDomainRoutes(
  app: FastifyInstance,
  options: {
    verifier: JwtVerifier | undefined;
    withTransaction?: UserTransactionRunner;
  }
): Promise<void> {
  const runTransaction = options.withTransaction ?? withAuthenticatedUserTransaction;

  app.post<{ Body: CreateDomainInput }>(
    "/api/v1/domains",
    {
      preHandler: createAuthenticate(options.verifier),
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["slug", "name"],
          properties: {
            slug: { type: "string", minLength: 1, maxLength: 80, pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$" },
            name: { type: "string", minLength: 1, maxLength: 120 },
            description: { type: ["string", "null"], maxLength: 2000 }
          }
        }
      }
    },
    async (request, reply) => {
      try {
        const item = await runTransaction(request, (tx) =>
          createDomain(tx, request.body)
        );
        return reply.code(201).send({ item });
      } catch (error) {
        if (error instanceof InputValidationError) {
          return reply.code(400).send({ error: "invalid_domain_input" });
        }
        if (isUniqueViolation(error)) {
          return reply.code(409).send({ error: "domain_slug_already_exists" });
        }
        return reply.code(503).send({ error: "domain_creation_unavailable" });
      }
    }
  );
}
