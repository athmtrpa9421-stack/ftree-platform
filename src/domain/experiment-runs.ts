import type { QueryResultRow } from "pg";
import type { UserTransaction } from "../db/tenant.js";
import { InputValidationError } from "./errors.js";

export const EXPERIMENT_RUN_OUTCOMES = ["pending", "passed", "failed", "inconclusive"] as const;
export type ExperimentRunOutcome = (typeof EXPERIMENT_RUN_OUTCOMES)[number];

export interface CreateExperimentRunInput {
  readonly experiment_id: string;
  readonly run_number: number;
  readonly started_at?: string | null;
  readonly ended_at?: string | null;
  readonly environment?: Record<string, unknown>;
  readonly result_summary?: string | null;
  readonly outcome?: ExperimentRunOutcome;
  readonly artifact_metadata?: Record<string, unknown>;
}

export interface ExperimentRunRecord extends QueryResultRow {
  id: string;
  experiment_id: string;
  run_number: number;
  started_at: string | null;
  ended_at: string | null;
  environment: Record<string, unknown>;
  result_summary: string | null;
  outcome: ExperimentRunOutcome;
  artifact_metadata: Record<string, unknown>;
  created_at: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function timestamp(value: string | null | undefined, name: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (!Number.isFinite(Date.parse(value))) throw new InputValidationError(`${name} must be a valid timestamp`);
  return new Date(value).toISOString();
}

function jsonObject(value: Record<string, unknown> | undefined, name: string): Record<string, unknown> {
  const normalized = value ?? {};
  if (typeof normalized !== "object" || normalized === null || Array.isArray(normalized)) {
    throw new InputValidationError(`${name} must be a JSON object`);
  }
  let serialized: string;
  try { serialized = JSON.stringify(normalized); }
  catch { throw new InputValidationError(`${name} must be JSON serializable`); }
  if (serialized.length > 16_384) throw new InputValidationError(`${name} must not exceed 16 KB`);
  return normalized;
}

export async function createExperimentRun(
  tx: UserTransaction,
  input: CreateExperimentRunInput
): Promise<ExperimentRunRecord> {
  if (!UUID_PATTERN.test(input.experiment_id)) throw new InputValidationError("experiment_id must be a UUID");
  if (!Number.isSafeInteger(input.run_number) || input.run_number <= 0) {
    throw new InputValidationError("run_number must be a positive safe integer");
  }
  const startedAt = timestamp(input.started_at, "started_at");
  const endedAt = timestamp(input.ended_at, "ended_at");
  if (startedAt && endedAt && Date.parse(endedAt) < Date.parse(startedAt)) {
    throw new InputValidationError("ended_at must not be earlier than started_at");
  }
  const outcome = input.outcome ?? "pending";
  if (!(EXPERIMENT_RUN_OUTCOMES as readonly string[]).includes(outcome)) {
    throw new InputValidationError("Experiment run outcome is invalid");
  }
  const summary = input.result_summary?.trim() || null;
  if (summary && summary.length > 8_000) throw new InputValidationError("Result summary is too long");
  const environment = jsonObject(input.environment, "environment");
  const artifacts = jsonObject(input.artifact_metadata, "artifact_metadata");

  const result = await tx.query<ExperimentRunRecord>(
    "INSERT INTO public.experiment_runs (user_id, experiment_id, run_number, started_at, ended_at, environment, result_summary, outcome, artifact_metadata) VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz, $6::jsonb, $7, $8, $9::jsonb) RETURNING id, experiment_id, run_number, started_at, ended_at, environment, result_summary, outcome, artifact_metadata, created_at",
    [tx.userId, input.experiment_id, input.run_number, startedAt, endedAt, JSON.stringify(environment), summary, outcome, JSON.stringify(artifacts)]
  );
  const row = result.rows[0];
  if (!row) throw new Error("Experiment run insert returned no row");
  return row;
}

export function isExperimentRunUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: unknown }).code === "23505";
}

export function isExperimentRunForeignKeyViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: unknown }).code === "23503";
}
