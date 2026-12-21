import type { QueryResultRow } from "pg";
import type { UserTransaction } from "../db/tenant.js";
import { InputValidationError } from "./errors.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requiredText(value: string, name: string, max: number): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > max) {
    throw new InputValidationError(`${name} must contain 1 to ${max} characters`);
  }
  return normalized;
}

function optionalText(value: string | null | undefined, name: string, max: number): string | null {
  if (value === undefined || value === null || value.trim() === "") return null;
  const normalized = value.trim();
  if (normalized.length > max) throw new InputValidationError(`${name} is too long`);
  return normalized;
}

function optionalUuid(value: string | null | undefined, name: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (!UUID_PATTERN.test(value)) throw new InputValidationError(`${name} must be a UUID`);
  return value;
}

function optionalTimestamp(value: string | null | undefined, name: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (!Number.isFinite(Date.parse(value))) throw new InputValidationError(`${name} must be a valid timestamp`);
  return new Date(value).toISOString();
}

export const CLAIM_STATUSES = ["proposed", "supported", "verified", "disputed", "rejected"] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

export interface CreateTechnicalClaimInput {
  readonly technology_id?: string | null;
  readonly statement: string;
  readonly claim_status?: ClaimStatus;
  readonly limitations?: string | null;
}

export interface TechnicalClaimRecord extends QueryResultRow {
  id: string;
  technology_id: string | null;
  statement: string;
  claim_status: ClaimStatus;
  limitations: string | null;
  created_at: string;
  updated_at: string;
}

export async function createTechnicalClaim(
  tx: UserTransaction,
  input: CreateTechnicalClaimInput
): Promise<TechnicalClaimRecord> {
  const technologyId = optionalUuid(input.technology_id, "technology_id");
  const statement = requiredText(input.statement, "Claim statement", 5000);
  const status = input.claim_status ?? "proposed";
  if (!(CLAIM_STATUSES as readonly string[]).includes(status)) {
    throw new InputValidationError("Claim status is invalid");
  }
  const limitations = optionalText(input.limitations, "Claim limitations", 4000);

  const result = await tx.query<TechnicalClaimRecord>(
    "INSERT INTO public.technical_claims (user_id, technology_id, statement, claim_status, limitations) VALUES ($1, $2, $3, $4, $5) RETURNING id, technology_id, statement, claim_status, limitations, created_at, updated_at",
    [tx.userId, technologyId, statement, status, limitations]
  );
  const row = result.rows[0];
  if (!row) throw new Error("Technical claim insert returned no row");
  return row;
}

export const DECISION_STATUSES = ["proposed", "accepted", "superseded", "rejected"] as const;
export type DecisionStatus = (typeof DECISION_STATUSES)[number];

export interface CreateArchitectureDecisionInput {
  readonly title: string;
  readonly status?: DecisionStatus;
  readonly context: string;
  readonly decision: string;
  readonly consequences?: string | null;
  readonly decided_at?: string | null;
  readonly supersedes_decision_id?: string | null;
}

export interface ArchitectureDecisionRecord extends QueryResultRow {
  id: string;
  title: string;
  status: DecisionStatus;
  context: string;
  decision: string;
  consequences: string | null;
  decided_at: string | null;
  supersedes_decision_id: string | null;
  created_at: string;
}

export async function createArchitectureDecision(
  tx: UserTransaction,
  input: CreateArchitectureDecisionInput
): Promise<ArchitectureDecisionRecord> {
  const title = requiredText(input.title, "Decision title", 240);
  const status = input.status ?? "proposed";
  if (!(DECISION_STATUSES as readonly string[]).includes(status)) {
    throw new InputValidationError("Decision status is invalid");
  }
  const context = requiredText(input.context, "Decision context", 5000);
  const decision = requiredText(input.decision, "Decision", 5000);
  const consequences = optionalText(input.consequences, "Decision consequences", 5000);
  const decidedAt = optionalTimestamp(input.decided_at, "decided_at");
  const supersedesId = optionalUuid(input.supersedes_decision_id, "supersedes_decision_id");

  const result = await tx.query<ArchitectureDecisionRecord>(
    "INSERT INTO public.architecture_decisions (user_id, title, status, context, decision, consequences, decided_at, supersedes_decision_id) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8) RETURNING id, title, status, context, decision, consequences, decided_at, supersedes_decision_id, created_at",
    [tx.userId, title, status, context, decision, consequences, decidedAt, supersedesId]
  );
  const row = result.rows[0];
  if (!row) throw new Error("Architecture decision insert returned no row");
  return row;
}

export const EXPERIMENT_STATUSES = ["planned", "running", "completed", "failed", "cancelled"] as const;
export type ExperimentStatus = (typeof EXPERIMENT_STATUSES)[number];

export interface CreateExperimentInput {
  readonly technology_id?: string | null;
  readonly title: string;
  readonly hypothesis?: string | null;
  readonly method?: string | null;
  readonly protocol?: string | null;
  readonly status?: ExperimentStatus;
}

export interface ExperimentRecord extends QueryResultRow {
  id: string;
  technology_id: string | null;
  title: string;
  hypothesis: string | null;
  method: string | null;
  protocol: string | null;
  status: ExperimentStatus;
  created_at: string;
  updated_at: string;
}

export async function createExperiment(
  tx: UserTransaction,
  input: CreateExperimentInput
): Promise<ExperimentRecord> {
  const technologyId = optionalUuid(input.technology_id, "technology_id");
  const title = requiredText(input.title, "Experiment title", 240);
  const status = input.status ?? "planned";
  if (!(EXPERIMENT_STATUSES as readonly string[]).includes(status)) {
    throw new InputValidationError("Experiment status is invalid");
  }
  const hypothesis = optionalText(input.hypothesis, "Hypothesis", 5000);
  const method = optionalText(input.method, "Method", 5000);
  const protocol = optionalText(input.protocol, "Protocol", 5000);

  const result = await tx.query<ExperimentRecord>(
    "INSERT INTO public.experiments (user_id, technology_id, title, hypothesis, method, protocol, status) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, technology_id, title, hypothesis, method, protocol, status, created_at, updated_at",
    [tx.userId, technologyId, title, hypothesis, method, protocol, status]
  );
  const row = result.rows[0];
  if (!row) throw new Error("Experiment insert returned no row");
  return row;
}

export function isForeignKeyViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null &&
    "code" in error && (error as { code?: unknown }).code === "23503";
}
