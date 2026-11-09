import { Hono } from "hono";
import { resolveDbMode } from "@axyron/db";
import { state } from "../lib/state.ts";

export const system = new Hono();

system.get("/ready", async (c) => {
  const mode = (() => { try { return state.mode; } catch { return resolveDbMode(process.env as any); } })();
  const checks: Record<string, any> = { dbMode: mode };
  let ok = true;
  try {
    if (mode === "postgres") {
      await state.pg.query("SELECT 1");
      checks.postgres = "ok";
    } else {
      state.sqlite.prepare("SELECT 1").get();
      checks.sqlite = "ok";
    }
  } catch (e: any) {
    ok = false;
    checks.db = "error";
    checks.error = String(e?.message || e).slice(0, 200);
  }
  return c.json({ ok, service: "AXYRON ATOMIC API", ready: ok, checks }, ok ? 200 : 503);
});
