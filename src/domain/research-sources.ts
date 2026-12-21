import type { QueryResultRow } from "pg";
import type { UserTransaction } from "../db/tenant.js";
import { InputValidationError } from "./errors.js";

export const RESEARCH_SOURCE_TYPES = [
  "standard",
  "rfc",
  "paper",
  "book",
  "official_docs",
  "website",
  "other"
] as const;

export type ResearchSourceType = (typeof RESEARCH_SOURCE_TYPES)[number];

export interface CreateResearchSourceInput {
  readonly source_type: ResearchSourceType;
  readonly title: string;
  readonly publisher?: string | null;
  readonly source_url?: string | null;
  readonly version_label?: string | null;
  readonly published_at?: string | null;
  readonly accessed_at?: string | null;
  readonly content_hash?: string | null;
  readonly metadata?: Record<string, unknown>;
}

export interface ResearchSourceRecord extends QueryResultRow {
  id: string;
  source_type: ResearchSourceType;
  title: string;
  publisher: string | null;
  source_url: string | null;
  version_label: string | null;
  published_at: string | null;
  accessed_at: string;
  content_hash: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

function optionalText(value: string | null | undefined, name: string, max: number): string | null {
  if (value === undefined || value === null || value.trim() === "") return null;
  const normalized = value.trim();
  if (normalized.length > max) throw new InputValidationError(`${name} is too long`);
  return normalized;
}

function timestamp(value: string | null | undefined, name: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (!Number.isFinite(Date.parse(value))) {
    throw new InputValidationError(`${name} must be a valid timestamp`);
  }
  return new Date(value).toISOString();
}

export async function createResearchSource(
  tx: UserTransaction,
  input: CreateResearchSourceInput
): Promise<ResearchSourceRecord> {
  if (!(RESEARCH_SOURCE_TYPES as readonly string[]).includes(input.source_type)) {
    throw new InputValidationError("Research source type is invalid");
  }

  const title = input.title.trim();
  if (!title || title.length > 300) {
    throw new InputValidationError("Research source title must contain 1 to 300 characters");
  }

  const publisher = optionalText(input.publisher, "Publisher", 160);
  const sourceUrl = optionalText(input.source_url, "Source URL", 2048);
  if (sourceUrl) {
    let parsed: URL;
    try {
      parsed = new URL(sourceUrl);
    } catch {
      throw new InputValidationError("Source URL must be a valid HTTP or HTTPS URL");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new InputValidationError("Source URL must use HTTP or HTTPS");
    }
  }

  const versionLabel = optionalText(input.version_label, "Version label", 120);
  const contentHash = optionalText(input.content_hash, "Content hash", 256);
  const publishedAt = timestamp(input.published_at, "Published date");
  const accessedAt = timestamp(input.accessed_at, "Accessed date");
  const metadata = input.metadata ?? {};
  if (
    typeof metadata !== "object" ||
    metadata === null ||
    Array.isArray(metadata)
  ) {
    throw new InputValidationError("Source metadata must be a JSON object");
  }
  if (JSON.stringify(metadata).length > 16_384) {
    throw new InputValidationError("Source metadata must not exceed 16 KB");
  }

  const result = await tx.query<ResearchSourceRecord>(
    "INSERT INTO public.research_sources (user_id, source_type, title, publisher, source_url, version_label, published_at, accessed_at, content_hash, metadata) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, COALESCE($8::timestamptz, now()), $9, $10::jsonb) RETURNING id, source_type, title, publisher, source_url, version_label, published_at, accessed_at, content_hash, metadata, created_at",
    [
      tx.userId,
      input.source_type,
      title,
      publisher,
      sourceUrl,
      versionLabel,
      publishedAt,
      accessedAt,
      contentHash,
      JSON.stringify(metadata)
    ]
  );
  const row = result.rows[0];
  if (!row) throw new Error("Research source insert returned no row");
  return row;
}
