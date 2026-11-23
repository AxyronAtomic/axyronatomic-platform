import { Hono } from "hono";
import { readFileSync } from "node:fs";
import { createMiddleware } from "hono/factory";
import { state } from "../lib/state.ts";
import { getMetricsSnapshot } from "../lib/metrics.ts";
import { requireAdmin, requireAuth } from "../middleware/auth.ts";
import { checkObjectStorageReadiness } from "../lib/object-storage.ts";
import { buildProductionReadinessReport } from "../lib/production-readiness.ts";

export const system = new Hono();

let serviceVersion = "unknown";
try {
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  serviceVersion = typeof pkg.version === "string" ? pkg.version : serviceVersion;
} catch {}

system.get("/live", (c) => c.json({
  ok: true,
  service: "AXYRON ATOMIC API",
  live: true,
  timestamp: new Date().toISOString(),
  uptimeSec: Math.floor(process.uptime()),
  version: serviceVersion,
}));

system.get("/ready", async (c) => {
  const mode = state.mode;
  const checks: Record<string, unknown> = { dbMode: mode };
  try {
    if (mode === "postgres") await state.pg.query("SELECT 1");
    else state.sqlite.prepare("SELECT 1").get();
    checks.database = "ok";
    const storage = await checkObjectStorageReadiness(process.env);
    checks.objectStorage = storage.ok ? "ok" : "unavailable";
    if (!storage.ok) {
      return c.json({ ok: false, service: "AXYRON ATOMIC API", ready: false, timestamp: new Date().toISOString(), checks, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
    }
    return c.json({ ok: true, service: "AXYRON ATOMIC API", ready: true, timestamp: new Date().toISOString(), checks, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 200);
  } catch {
    checks.database = "unavailable";
    return c.json({ ok: false, service: "AXYRON ATOMIC API", ready: false, timestamp: new Date().toISOString(), checks, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
  }
});


system.get("/readiness", requireAuth, requireAdmin, async (c) => {
  const report = await buildProductionReadinessReport(process.env);
  return c.json({ ok: report.ready, ...report }, report.ready ? 200 : 503);
});

system.get("/status", requireAuth, requireAdmin, (c) => c.json({
  ok: true,
  service: "AXYRON ATOMIC API",
  env: process.env.APP_ENV || process.env.NODE_ENV || "unknown",
  dbMode: state.mode,
  pid: process.pid,
  uptimeSec: Math.floor(process.uptime()),
  timestamp: new Date().toISOString(),
  version: serviceVersion,
}));

system.get("/metrics", requireAuth, requireAdmin, (c) => c.json({
  ok: true,
  service: "AXYRON ATOMIC API",
  timestamp: new Date().toISOString(),
  metrics: getMetricsSnapshot(),
}));
