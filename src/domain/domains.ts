import type { QueryResultRow } from "pg";
import type { UserTransaction } from "../db/tenant.js";
import { InputValidationError } from "./errors.js";

export interface CreateDomainInput {
  readonly slug: string;
  readonly name: string;
  readonly description?: string | null;
}

export interface DomainRecord extends QueryResultRow {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  created_at: string;
}

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export async function createDomain(
  tx: UserTransaction,
  input: CreateDomainInput
): Promise<DomainRecord> {
  const slug = input.slug.trim();
  const name = input.name.trim();
  const description = input.description?.trim() || null;

  if (!SLUG_PATTERN.test(slug) || slug.length > 80) {
    throw new InputValidationError("Domain slug must be lowercase letters, digits and single hyphens");
  }
  if (!name || name.length > 120) {
    throw new InputValidationError("Domain name must contain 1 to 120 characters");
  }
  if (description && description.length > 2000) {
    throw new InputValidationError("Domain description must not exceed 2000 characters");
  }

  const result = await tx.query<DomainRecord>(
    "INSERT INTO public.domains (user_id, slug, name, description) VALUES ($1, $2, $3, $4) RETURNING id, slug, name, description, created_at",
    [tx.userId, slug, name, description]
  );
  const row = result.rows[0];
  if (!row) throw new Error("Domain insert returned no row");
  return row;
}

export function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null &&
    "code" in error && (error as { code?: unknown }).code === "23505";
}
