import { isPg, pg } from "./db.ts";
import { state } from "./state.ts";

export const AUTO_MODEL_ID = "auto-model";

export type ModelOverride = {
  modelId: string;
  enabled: boolean;
  reason: string | null;
  updatedBy: string | null;
  updatedAt: string | null;
};

function iso(value: unknown): string | null {
  if (value == null) return null;
  const d = value instanceof Date ? value : new Date(typeof value === "number" ? value : String(value));
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

function mapRow(row: any): ModelOverride {
  return {
    modelId: String(row.model_id),
    enabled: row.enabled === true || row.enabled === 1,
    reason: row.reason ?? null,
    updatedBy: row.updated_by ?? null,
    updatedAt: iso(row.updated_at),
  };
}

/**
 * Reads persisted overrides. Intentionally not cached and intentionally throws on
 * storage errors: callers on user-facing paths must fail closed instead of
 * silently exposing a model an administrator may have disabled.
 */
export async function listModelOverrides(): Promise<ModelOverride[]> {
  const rows = isPg()
    ? (await pg().query("SELECT model_id,enabled,reason,updated_by,updated_at FROM admin_model_overrides ORDER BY model_id")).rows
    : state.sqlite.prepare("SELECT model_id,enabled,reason,updated_by,updated_at FROM admin_model_overrides ORDER BY model_id").all();
  return rows.map(mapRow);
}

export async function getDisabledModelIds(): Promise<Set<string>> {
  const rows = isPg()
    ? (await pg().query("SELECT model_id FROM admin_model_overrides WHERE enabled=FALSE")).rows
    : state.sqlite.prepare("SELECT model_id FROM admin_model_overrides WHERE enabled=0").all();
  return new Set((rows as any[]).map((r) => String(r.model_id)));
}

/** Automatic selection is never subject to an override. */
export function isModelEnabled(modelId: string, disabled: Set<string>): boolean {
  return modelId === AUTO_MODEL_ID || !disabled.has(modelId);
}

export function filterEnabledModels<T extends { id: string }>(models: T[], disabled: Set<string>): T[] {
  return models.filter((m) => isModelEnabled(m.id, disabled));
}
