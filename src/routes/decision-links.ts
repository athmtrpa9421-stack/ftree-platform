import type { FastifyInstance, FastifyReply } from "fastify";
import { createAuthenticate } from "../auth/plugin.js";
import type { JwtVerifier } from "../auth/jwt.js";
import { withAuthenticatedUserTransaction } from "../auth/database.js";
import {
  createDecisionClaimLink, createDecisionContradictionLink, createDecisionEvidenceLink, createDecisionUncertaintyLink,
  isDecisionLinkForeignKeyViolation, isDecisionLinkUniqueViolation,
  type CreateDecisionClaimLinkInput, type CreateDecisionContradictionLinkInput,
  type CreateDecisionEvidenceLinkInput, type CreateDecisionUncertaintyLinkInput
} from "../domain/decision-links.js";
import { InputValidationError } from "../domain/errors.js";
import type { UserTransactionRunner } from "./resources.js";

const UUID = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$";
const rationale = { type: ["string", "null"], maxLength: 5000 } as const;
function sendError(reply: FastifyReply, error: unknown) {
  if (error instanceof InputValidationError) return reply.code(400).send({ error: "invalid_decision_link_input" });
  if (isDecisionLinkForeignKeyViolation(error)) return reply.code(409).send({ error: "decision_or_related_record_not_found" });
  if (isDecisionLinkUniqueViolation(error)) return reply.code(409).send({ error: "decision_link_already_exists" });
  return reply.code(503).send({ error: "decision_link_creation_unavailable" });
}

export async function registerDecisionLinkRoutes(
  app: FastifyInstance,
  options: { verifier: JwtVerifier | undefined; withTransaction?: UserTransactionRunner }
): Promise<void> {
  const run = options.withTransaction ?? withAuthenticatedUserTransaction;

  app.post<{ Body: CreateDecisionClaimLinkInput }>("/api/v1/decision-claim-links", {
    preHandler: createAuthenticate(options.verifier),
    schema: { body: { type: "object", additionalProperties: false, required: ["decision_id", "claim_id"], properties: {
      decision_id: { type: "string", pattern: UUID }, claim_id: { type: "string", pattern: UUID },
      relationship: { type: "string", minLength: 1, maxLength: 100 }, rationale
    } } }
  }, async (request, reply) => {
    try { const item = await run(request, (tx) => createDecisionClaimLink(tx, request.body)); return reply.code(201).send({ item }); }
    catch (error) { return sendError(reply, error); }
  });

  app.post<{ Body: CreateDecisionContradictionLinkInput }>("/api/v1/decision-contradiction-links", {
    preHandler: createAuthenticate(options.verifier),
    schema: { body: { type: "object", additionalProperties: false, required: ["decision_id", "contradiction_id"], properties: {
      decision_id: { type: "string", pattern: UUID }, contradiction_id: { type: "string", pattern: UUID }, rationale
    } } }
  }, async (request, reply) => {
    try { const item = await run(request, (tx) => createDecisionContradictionLink(tx, request.body)); return reply.code(201).send({ item }); }
    catch (error) { return sendError(reply, error); }
  });

  app.post<{ Body: CreateDecisionEvidenceLinkInput }>("/api/v1/decision-evidence-links", {
    preHandler: createAuthenticate(options.verifier),
    schema: { body: { type: "object", additionalProperties: false, required: ["decision_id", "evidence_id"], properties: {
      decision_id: { type: "string", pattern: UUID }, evidence_id: { type: "string", pattern: UUID },
      provenance_snapshot_id: { type: "string", pattern: UUID }, rationale
    } } }
  }, async (request, reply) => {
    try { const item = await run(request, (tx) => createDecisionEvidenceLink(tx, request.body)); return reply.code(201).send({ item }); }
    catch (error) { return sendError(reply, error); }
  });

  app.post<{ Body: CreateDecisionUncertaintyLinkInput }>("/api/v1/decision-uncertainty-links", {
    preHandler: createAuthenticate(options.verifier),
    schema: { body: { type: "object", additionalProperties: false, required: ["decision_id", "uncertainty_id"], properties: {
      decision_id: { type: "string", pattern: UUID }, uncertainty_id: { type: "string", pattern: UUID }, rationale
    } } }
  }, async (request, reply) => {
    try { const item = await run(request, (tx) => createDecisionUncertaintyLink(tx, request.body)); return reply.code(201).send({ item }); }
    catch (error) { return sendError(reply, error); }
  });
}
