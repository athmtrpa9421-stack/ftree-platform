import type { QueryResultRow } from "pg";
import type { UserTransaction } from "../db/tenant.js";
import { InputValidationError } from "./errors.js";

export interface CreateDecisionEventInput {
  readonly decision_id: string;
  readonly event_type: string;
  readonly payload?: Record<string, unknown>;
}
export interface DecisionEventRecord extends QueryResultRow {
  id: string; decision_id: string; event_type: string;
  payload: Record<string, unknown>; recorded_at: string; actor_id: string | null;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_PAYLOAD_BYTES = 16 * 1024;

export async function createDecisionEvent(
  tx: UserTransaction,
  input: CreateDecisionEventInput
): Promise<DecisionEventRecord | null> {
  if (!UUID_PATTERN.test(input.decision_id)) throw new InputValidationError("decision_id must be a UUID");
  const eventType = input.event_type.trim();
  if (!eventType || eventType.length > 120) throw new InputValidationError("event_type must contain 1 to 120 characters");
  const payload = input.payload ?? {};
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new InputValidationError("payload must be a JSON object");
  }
  let serialized: string;
  try { serialized = JSON.stringify(payload); }
  catch { throw new InputValidationError("payload must be JSON serializable"); }
  if (new TextEncoder().encode(serialized).byteLength > MAX_PAYLOAD_BYTES) {
    throw new InputValidationError("payload exceeds 16 KB");
  }

  const created = await tx.query<{ event_id: string }>(
    "SELECT public.ftree_record_decision_event_v1($1::uuid, $2::text, $3::jsonb) AS event_id",
    [input.decision_id, eventType, serialized]
  );
  const eventId = created.rows[0]?.event_id;
  if (!eventId) return null;
  const result = await tx.query<DecisionEventRecord>(
    `SELECT id, decision_id, event_type, payload, recorded_at, actor_id
       FROM public.decision_events
      WHERE id = $1 AND user_id = $2`,
    [eventId, tx.userId]
  );
  return result.rows[0] ?? null;
}

export function isDecisionEventNotFoundOrForbidden(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: unknown }).code === "42501";
}
export function isDecisionEventForeignKeyViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: unknown }).code === "23503";
}
