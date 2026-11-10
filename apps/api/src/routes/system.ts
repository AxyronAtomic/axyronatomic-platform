import { Hono } from "hono";
import { state } from "../lib/state.ts";

export const system = new Hono();

system.get("/ready", async (c) => {
  const mode = state.mode;
  try {
    if (mode === "postgres") await state.pg.query("SELECT 1");
    else state.sqlite.prepare("SELECT 1").get();
    return c.json({ ok: true, service: "AXYRON ATOMIC API", ready: true, checks: { database: "ok", dbMode: mode } }, 200);
  } catch {
    return c.json({ ok: false, service: "AXYRON ATOMIC API", ready: false, checks: { database: "unavailable", dbMode: mode } }, 503);
  }
});
