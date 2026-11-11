import { Hono } from "hono";
import { z } from "zod/v3";
import type { Authed } from "../middleware/auth.ts";
import { requireAdmin, requireAuth } from "../middleware/auth.ts";
import { getAeeUnitOfWorkFactory, isPostgresRuntime } from "../lib/state.ts";
import {
  coordinateAction,
  getSummary,
  setCoreMode,
} from "@axyron/aee-contracts-service";

export const aeeContracts = new Hono<Authed>();
aeeContracts.use("*", requireAuth, requireAdmin);

function unavailableResponse(c: any, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (message === "aee_postgres_adapter_not_implemented") {
    return c.json({ ok: false, error: message, persistence: "postgres", retryable: false }, 503);
  }
  if (message === "aee_core_disabled") {
    return c.json({ ok: false, error: message }, 409);
  }
  return c.json({ ok: false, error: "aee_contract_operation_failed" }, 503);
}

aeeContracts.get("/summary", async (c) => {
  try {
    return c.json(await contractBackedCore.getSummary(getAeeUnitOfWorkFactory()));
  } catch (error) {
    return unavailableResponse(c, error);
  }
});

aeeContracts.post("/core/state", async (c) => {
  const user = c.get("user");
  const parsed = z.object({
    mode: z.enum(["disabled", "advisory", "guarded"]),
    policyProfile: z.string().min(3).max(80).optional(),
  }).safeParse(await c.req.json());
  if (!parsed.success) return c.json({ ok: false, error: "invalid_request", issues: parsed.error.issues }, 400);

  try {
    const core = await contractBackedCore.setCoreMode(
      getAeeUnitOfWorkFactory(),
      user.id,
      parsed.data.mode,
      parsed.data.policyProfile,
    );
    return c.json({ ok: true, core });
  } catch (error) {
    return unavailableResponse(c, error);
  }
});

aeeContracts.post("/core/actions", async (c) => {
  const user = c.get("user");
  const parsed = z.object({
    engine: z.enum(["atomic_core", "memory", "learning", "research", "optimization", "training", "experiment", "evaluation", "evolution", "recovery"]),
    action: z.string().min(2).max(80).regex(/^[a-zA-Z0-9._:-]+$/),
    payload: z.record(z.unknown()).optional(),
  }).safeParse(await c.req.json());
  if (!parsed.success) return c.json({ ok: false, error: "invalid_request", issues: parsed.error.issues }, 400);

  try {
    const result = await contractBackedCore.coordinateAction(getAeeUnitOfWorkFactory(), {
      ...parsed.data,
      requestedBy: user.id,
      dryRun: true,
    });
    return c.json(result);
  } catch (error) {
    return unavailableResponse(c, error);
  }
});

aeeContracts.get("/persistence", (c) => c.json({
  ok: true,
  adapter: isPostgresRuntime() ? "postgres" : "sqlite",
  available: !isPostgresRuntime(),
  reason: isPostgresRuntime() ? "aee_postgres_adapter_not_implemented" : "sqlite_contract_adapter_available",
}));
