import { Hono } from "hono";
import { z } from "zod";
import type { Authed } from "../middleware/auth.ts";
import { requireAdmin, requireAuth } from "../middleware/auth.ts";
import { getDb } from "../lib/state.ts";
import { coordinateAction, getSummary, setCoreMode } from "@axyron/aee";

export const aee = new Hono<Authed>();
aee.use("*", requireAuth, requireAdmin);

aee.get("/summary", (c) => c.json(getSummary(getDb())));

aee.post("/core/state", async (c) => {
  const user = c.get("user");
  const body = z.object({ mode: z.enum(["disabled", "advisory", "guarded"]), policyProfile: z.string().min(3).max(80).optional() }).parse(await c.req.json());
  const core = setCoreMode(getDb(), user.id, body.mode, body.policyProfile);
  return c.json({ ok: true, core, note: "Modo actualizado localmente. Políticas inmutables de seguridad permanecen activas; sin efectos reales." });
});

aee.post("/core/actions", async (c) => {
  const user = c.get("user");
  const body = z.object({
    engine: z.enum(["atomic_core","memory","learning","research","optimization","training","experiment","evaluation","evolution","recovery"]),
    action: z.string().min(2).max(80).regex(/^[a-zA-Z0-9._:-]+$/),
    payload: z.record(z.unknown()).optional(),
  }).parse(await c.req.json());
  try {
    return c.json(coordinateAction(getDb(), { ...body, requestedBy: user.id, dryRun: true }));
  } catch (e) {
    return c.json({ ok: false, error: String(e) }, 400);
  }
});
