import { Hono } from "hono";
import { requireAuth, type Authed } from "../middleware/auth.ts";
import { getPg, isPostgresRuntime, state } from "../lib/state.ts";
import { computeModelRegistryEnabled } from "../lib/compute-flags.ts";
import { mapComputeModelRow, publicComputeModel } from "../lib/compute-models.ts";

export const computeModels = new Hono<Authed>();
computeModels.use("*", requireAuth);

computeModels.get("/", async (c) => {
  if (!computeModelRegistryEnabled()) {
    return c.json({ ok: false, error: "compute_model_registry_disabled" }, 503);
  }
  try {
    const rows = isPostgresRuntime()
      ? (await getPg().query(
          `SELECT id, name, version, license, license_url, license_verified, artifact_sha256,
                  size_bytes, context_length, min_vram_mb, runtime, capabilities_json, status,
                  created_by_user_id, approved_by_user_id, approved_at_ms, disabled_reason,
                  created_at_ms, updated_at_ms
           FROM compute_models
           WHERE status='approved' AND license_verified=1
           ORDER BY name ASC, version DESC LIMIT 200`,
        )).rows
      : state.sqlite.prepare(
          `SELECT id, name, version, license, license_url, license_verified, artifact_sha256,
                  size_bytes, context_length, min_vram_mb, runtime, capabilities_json, status,
                  created_by_user_id, approved_by_user_id, approved_at_ms, disabled_reason,
                  created_at_ms, updated_at_ms
           FROM compute_models
           WHERE status='approved' AND license_verified=1
           ORDER BY name ASC, version DESC LIMIT 200`,
        ).all();
    return c.json({ ok: true, models: rows.map((row: any) => publicComputeModel(mapComputeModelRow(row))) });
  } catch {
    return c.json({ ok: false, error: "compute_model_catalog_unavailable" }, 503);
  }
});
