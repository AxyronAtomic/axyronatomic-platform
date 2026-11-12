import { Hono } from "hono";
import { z } from "zod/v3";
import type { Authed } from "../middleware/auth.ts";
import { requireAdmin, requireAuth, requirePermission } from "../middleware/auth.ts";
import { getAeeUnitOfWorkFactory, initState, isPostgresRuntime } from "../lib/state.ts";
import { contractBackedCore } from "@axyron/aee";

export const aeeContracts = new Hono<Authed>();
aeeContracts.use("*", requireAuth, requireAdmin);

function unavailableResponse(c: any, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (message === "aee_core_disabled") {
    return c.json({ ok: false, error: message }, 409);
  }
  return c.json({ ok: false, error: "aee_contract_operation_failed" }, 503);
}

// Mutating core configuration and coordinating actions require write permission,
// not merely the admin:read permission applied to the route group.
aeeContracts.post("/core/state", requirePermission("admin:write"), async (c) => {
  const user = c.get("user");
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({
    mode: z.enum(["disabled", "advisory", "guarded"]),
    policyProfile: z.string().min(3).max(80).optional(),
  }).safeParse(body);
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

aeeContracts.post("/core/actions", requirePermission("admin:write"), async (c) => {
  const user = c.get("user");
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({
    engine: z.enum(["atomic_core", "memory", "learning", "research", "optimization", "training", "experiment", "evaluation", "evolution", "recovery"]),
    action: z.string().min(2).max(80).regex(/^[a-zA-Z0-9._:-]+$/),
    payload: z.record(z.unknown()).optional(),
  }).safeParse(body);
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

aeeContracts.get("/summary", async (c) => {
  try {
    return c.json(await contractBackedCore.getSummary(getAeeUnitOfWorkFactory()));
  } catch (error) {
    return unavailableResponse(c, error);
  }
});

export async function checkAeePersistence(
  factory: ReturnType<typeof getAeeUnitOfWorkFactory>,
  adapter: "postgres" | "sqlite",
) {
  try {
    // Execute a real read inside the adapter transaction. A configured URL or
    // an allocated pool alone is not proof that persistence is reachable.
    await factory.withTransaction(async (uow) => {
      await uow.coreState.get("__aee_persistence_healthcheck__");
    });
    return {
      ok: true,
      adapter,
      available: true,
      status: "healthy" as const,
      reason: `${adapter}_persistence_query_succeeded`,
    };
  } catch {
    // Never expose driver messages, connection strings, or infrastructure details.
    return {
      ok: false,
      adapter,
      available: false,
      status: "unavailable" as const,
      reason: "persistence_health_check_failed",
    };
  }
}

aeeContracts.get("/persistence", async (c) => {
  const configuredAdapter = isPostgresRuntime() ? "postgres" : "sqlite";
  try {
    const runtime = await initState();
    const status = await checkAeePersistence(getAeeUnitOfWorkFactory(), runtime.mode);
    return c.json(status, status.available ? 200 : 503);
  } catch {
    // Initialization/migration failures are also an unavailable persistence
    // state; do not report healthy merely because a driver is configured.
    return c.json({
      ok: false,
      adapter: configuredAdapter,
      available: false,
      status: "unavailable",
      reason: "persistence_initialization_failed",
    }, 503);
  }
});
