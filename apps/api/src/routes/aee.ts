import { Hono } from "hono";
import type { Authed } from "../middleware/auth.ts";

export const aee = new Hono<Authed>();
// SECURITY: legacy non-governed AEE routes are permanently disabled. They must
// never be mounted; all AEE operations must flow through governed contracts and
// /api/aee/governance with central authorization and evidence controls.
aee.use("*", () =>
  Promise.resolve(new Response(JSON.stringify({ ok: false, error: "legacy_aee_route_disabled" }), {
    status: 410,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  })),
);
