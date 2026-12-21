import type { QueryResultRow } from "pg";
import type { UserTransaction } from "../db/tenant.js";
import { InputValidationError } from "./errors.js";

export const TECHNOLOGY_LIFECYCLE_STATUSES = [
  "research",
  "design",
  "implementation",
  "validated",
  "deprecated"
] as const;

export type TechnologyLifecycleStatus = (typeof TECHNOLOGY_LIFECYCLE_STATUSES)[number];

export interface CreateTechnologyInput {
  readonly domain_id?: string | null;
  readonly name: string;
  readonly description?: string | null;
  readonly lifecycle_status?: TechnologyLifecycleStatus;
}

export interface TechnologyRecord extends QueryResultRow {
  id: string;
  domain_id: string | null;
  name: string;
  description: string | null;
  lifecycle_status: TechnologyLifecycleStatus;
  created_at: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function createTechnology(
  tx: UserTransaction,
  input: CreateTechnologyInput
): Promise<TechnologyRecord> {
  const name = input.name.trim();
  const description = input.description?.trim() || null;
  const domainId = input.domain_id ?? null;
  const lifecycleStatus = input.lifecycle_status ?? "research";

  if (!name || name.length > 160) {
    throw new InputValidationError("Technology name must contain 1 to 160 characters");
  }
  if (description && description.length > 4000) {
    throw new InputValidationError("Technology description must not exceed 4000 characters");
  }
  if (domainId !== null && !UUID_PATTERN.test(domainId)) {
    throw new InputValidationError("Technology domain_id must be a valid UUID");
  }
  if (!(TECHNOLOGY_LIFECYCLE_STATUSES as readonly string[]).includes(lifecycleStatus)) {
    throw new InputValidationError("Technology lifecycle status is invalid");
  }

  const result = await tx.query<TechnologyRecord>(
    "INSERT INTO public.technologies (user_id, domain_id, name, description, lifecycle_status) VALUES ($1, $2, $3, $4, $5) RETURNING id, domain_id, name, description, lifecycle_status, created_at",
    [tx.userId, domainId, name, description, lifecycleStatus]
  );
  const row = result.rows[0];
  if (!row) throw new Error("Technology insert returned no row");
  return row;
}
