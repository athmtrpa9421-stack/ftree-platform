import type { FastifyInstance } from "fastify";
import { createAuthenticate } from "../auth/plugin.js";
import type { JwtVerifier } from "../auth/jwt.js";
import { withAuthenticatedUserTransaction } from "../auth/database.js";
import {
  CLAIM_GOVERNANCE_STATUSES, createClaimGovernanceTransition,
  isClaimGovernanceConflict, isClaimGovernanceNotFoundOrForbidden,
  isClaimGovernanceTransitionRejected, type CreateClaimGovernanceTransitionInput
} from "../domain/claim-governance.js";
import { InputValidationError } from "../domain/errors.js";
import type { UserTransactionRunner } from "./resources.js";

const UUID_PATTERN = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$";

export async function registerClaimGovernanceRoutes(
  app: FastifyInstance,
  options: { verifier: JwtVerifier | undefined; withTransaction?: UserTransactionRunner }
): Promise<void> {
  const runTransaction = options.withTransaction ?? withAuthenticatedUserTransaction;
  app.post<{ Body: CreateClaimGovernanceTransitionInput }>(
    "/api/v1/claim-governance-transitions",
    {
      preHandler: createAuthenticate(options.verifier),
      schema: { body: {
        type: "object", additionalProperties: false,
        required: ["claim_id", "new_status", "rationale", "evidence_ids"],
        properties: {
          claim_id: { type: "string", pattern: UUID_PATTERN },
          new_status: { type: "string", enum: [...CLAIM_GOVERNANCE_STATUSES] },
          rationale: { type: "string", minLength: 10, maxLength: 5000 },
          evidence_ids: { type: "array", minItems: 1, maxItems: 100, uniqueItems: true,
            items: { type: "string", pattern: UUID_PATTERN } }
        }
      } }
    },
    async (request, reply) => {
      try {
        const item = await runTransaction(request, (tx) => createClaimGovernanceTransition(tx, request.body));
        if (!item) return reply.code(404).send({ error: "claim_not_found" });
        return reply.code(201).send({ item });
      } catch (error) {
        if (error instanceof InputValidationError) return reply.code(400).send({ error: "invalid_claim_governance_transition" });
        if (isClaimGovernanceNotFoundOrForbidden(error)) return reply.code(404).send({ error: "claim_or_evidence_not_found" });
        if (isClaimGovernanceTransitionRejected(error)) return reply.code(400).send({ error: "claim_governance_transition_rejected" });
        if (isClaimGovernanceConflict(error)) return reply.code(409).send({ error: "claim_governance_reference_conflict" });
        return reply.code(503).send({ error: "claim_governance_unavailable" });
      }
    }
  );
}
