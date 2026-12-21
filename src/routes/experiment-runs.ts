import type { FastifyInstance } from "fastify";
import { createAuthenticate } from "../auth/plugin.js";
import type { JwtVerifier } from "../auth/jwt.js";
import { withAuthenticatedUserTransaction } from "../auth/database.js";
import {
  createExperimentRun,
  EXPERIMENT_RUN_OUTCOMES,
  isExperimentRunForeignKeyViolation,
  isExperimentRunUniqueViolation,
  type CreateExperimentRunInput
} from "../domain/experiment-runs.js";
import { InputValidationError } from "../domain/errors.js";
import type { UserTransactionRunner } from "./resources.js";

const UUID_PATTERN = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$";

export async function registerExperimentRunRoutes(
  app: FastifyInstance,
  options: { verifier: JwtVerifier | undefined; withTransaction?: UserTransactionRunner }
): Promise<void> {
  const runTransaction = options.withTransaction ?? withAuthenticatedUserTransaction;
  app.post<{ Body: CreateExperimentRunInput }>("/api/v1/experiment-runs", {
    preHandler: createAuthenticate(options.verifier),
    schema: {
      body: {
        type: "object",
        additionalProperties: false,
        required: ["experiment_id", "run_number"],
        properties: {
          experiment_id: { type: "string", pattern: UUID_PATTERN },
          run_number: { type: "integer", minimum: 1, maximum: 2147483647 },
          started_at: { type: ["string", "null"], maxLength: 64 },
          ended_at: { type: ["string", "null"], maxLength: 64 },
          environment: { type: "object", additionalProperties: true },
          result_summary: { type: ["string", "null"], maxLength: 8000 },
          outcome: { type: "string", enum: [...EXPERIMENT_RUN_OUTCOMES] },
          artifact_metadata: { type: "object", additionalProperties: true }
        }
      }
    }
  }, async (request, reply) => {
    try {
      const item = await runTransaction(request, (tx) => createExperimentRun(tx, request.body));
      return reply.code(201).send({ item });
    } catch (error) {
      if (error instanceof InputValidationError) return reply.code(400).send({ error: "invalid_experiment_run_input" });
      if (isExperimentRunForeignKeyViolation(error)) return reply.code(409).send({ error: "experiment_not_found" });
      if (isExperimentRunUniqueViolation(error)) return reply.code(409).send({ error: "experiment_run_number_conflict" });
      return reply.code(503).send({ error: "experiment_run_creation_unavailable" });
    }
  });
}
