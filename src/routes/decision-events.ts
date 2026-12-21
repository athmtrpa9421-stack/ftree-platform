import type { FastifyInstance } from "fastify";
import { createAuthenticate } from "../auth/plugin.js";
import type { JwtVerifier } from "../auth/jwt.js";
import { withAuthenticatedUserTransaction } from "../auth/database.js";
import {
  createDecisionEvent, isDecisionEventForeignKeyViolation,
  isDecisionEventNotFoundOrForbidden, type CreateDecisionEventInput
} from "../domain/decision-events.js";
import { InputValidationError } from "../domain/errors.js";
import type { UserTransactionRunner } from "./resources.js";

const UUID_PATTERN = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$";

export async function registerDecisionEventRoutes(
  app: FastifyInstance,
  options: { verifier: JwtVerifier | undefined; withTransaction?: UserTransactionRunner }
): Promise<void> {
  const runTransaction = options.withTransaction ?? withAuthenticatedUserTransaction;
  app.post<{ Body: CreateDecisionEventInput }>(
    "/api/v1/decision-events",
    {
      preHandler: createAuthenticate(options.verifier),
      schema: { body: {
        type: "object", additionalProperties: false,
        required: ["decision_id", "event_type"],
        properties: {
          decision_id: { type: "string", pattern: UUID_PATTERN },
          event_type: { type: "string", minLength: 1, maxLength: 120 },
          payload: { type: "object", maxProperties: 100 }
        }
      } }
    },
    async (request, reply) => {
      try {
        const item = await runTransaction(request, (tx) => createDecisionEvent(tx, request.body));
        if (!item) return reply.code(404).send({ error: "decision_not_found" });
        return reply.code(201).send({ item });
      } catch (error) {
        if (error instanceof InputValidationError) return reply.code(400).send({ error: "invalid_decision_event_input" });
        if (isDecisionEventNotFoundOrForbidden(error)) return reply.code(404).send({ error: "decision_not_found" });
        if (isDecisionEventForeignKeyViolation(error)) return reply.code(409).send({ error: "decision_not_found" });
        return reply.code(503).send({ error: "decision_event_creation_unavailable" });
      }
    }
  );
}
