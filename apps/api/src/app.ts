import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { APP_NAME } from "@axyron/shared";
import { auth } from "./routes/auth.ts";
import { billing } from "./routes/billing.ts";
import { chat } from "./routes/chat.ts";
import { inference } from "./routes/inference.ts";
import { admin } from "./routes/admin.ts";
import { webhooks } from "./routes/webhooks.ts";
import { gpuBridge } from "./routes/gpu-bridge.ts";
import { gpuBridgeWorker } from "./routes/gpu-bridge-worker.ts";
import { openApiLite } from "./openapi.ts";
import { system } from "./routes/system.ts";
import { aeeContracts } from "./routes/aee-contracts.ts";
import { aeeGovernance } from "./routes/aee-governance.ts";
import { aeeOrchestration } from "./routes/aee-orchestration.ts";
import { rateLimit } from "./middleware/rate-limit.ts";
import { requestLog } from "./middleware/request-log.ts";
import { bodyLimit } from "./middleware/body-limit.ts";
import { isProductionEnvironment } from "./lib/env.ts";
import { modelArtifactSummary } from "./lib/model.ts";

const sha256Digest = (value: string) => createHash("sha256").update(value).digest();

export const app = new Hono();
app.use("/api/*", async (c, next) => {
  const incoming = c.req.header("x-request-id") || "";
  const requestId = /^[A-Za-z0-9._:-]{8,128}$/.test(incoming) ? incoming : randomUUID();
  c.header("x-request-id", requestId);
  c.header("x-content-type-options", "nosniff");
  c.header("x-frame-options", "DENY");
  c.header("referrer-policy", "no-referrer");
  c.header("permissions-policy", "camera=(), microphone=(), geolocation=(), payment=()");
  c.header("cache-control", "no-store");
  c.header("content-security-policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  c.header("x-permitted-cross-domain-policies", "none");
  await next();
});
app.use("/api/*", requestLog);
// Edge-origin authentication. When the API sits behind the Cloudflare edge gateway,
// the gateway sends `x-edge-secret`; requests that skip the edge (WAF, header
// hygiene, edge rate limits) are rejected here.
//  - EDGE_ORIGIN_SECRET set            -> header required and compared in constant time.
//  - REQUIRE_EDGE_ORIGIN_SECRET=true   -> fail closed (503) if the secret is not configured.
//  - neither                           -> no-op (direct deployments, local development).
// /api/health stays reachable for platform health checks.
app.use("/api/*", async (c, next) => {
  if (c.req.path === "/api/health") return next();
  const requestId = c.res.headers.get("x-request-id") || undefined;
  const expected = process.env.EDGE_ORIGIN_SECRET || "";
  const required = /^(1|true|yes)$/i.test(process.env.REQUIRE_EDGE_ORIGIN_SECRET || "");
  if (!expected) {
    if (!required) return next();
    return c.json({ ok: false, error: "edge_origin_secret_not_configured", ...(requestId ? { requestId } : {}) }, 503);
  }
  const provided = c.req.header("x-edge-secret") || "";
  if (!timingSafeEqual(sha256Digest(provided), sha256Digest(expected))) {
    return c.json({ ok: false, error: "forbidden_origin", ...(requestId ? { requestId } : {}) }, 403);
  }
  return next();
});
app.onError((err, c) => {
  const requestId = c.res.headers.get("x-request-id") || c.req.header("x-request-id") || undefined;
  const safe = err instanceof Error ? err.message : "unknown_error";
  console.error(JSON.stringify({
    level: "error",
    event: "api.unhandled_error",
    requestId,
    method: c.req.method,
    path: c.req.path,
    message: safe.slice(0, 300),
  }));
  return c.json({ ok: false, error: "internal_error", ...(requestId ? { requestId } : {}) }, 500);
});
const corsOrigin = process.env.CORS_ORIGIN || (isProductionEnvironment() ? "https://axyronatomic.com" : "*");
app.use("/api/*", cors({
  origin: corsOrigin,
  allowHeaders: ["authorization", "content-type", "x-qvapay-signature", "x-signature", "x-qvapay-timestamp", "x-request-id", "idempotency-key"],
  allowMethods: ["GET", "POST", "PATCH", "OPTIONS"],
  exposeHeaders: ["x-request-id", "x-ratelimit-limit", "x-ratelimit-remaining", "x-ratelimit-window", "retry-after"],
}));
app.use("/api/*", bodyLimit(Number(process.env.API_MAX_BODY_BYTES || 1_000_000), {
  "/api/gpu-bridge/worker/transfers/part": 8_000_000,
}));
app.use("/api/*", rateLimit({ bucket: "api", limit: process.env.APP_ENV === "test" ? 10000 : 300, windowMs: 60_000 }));
app.use("/api/auth/login", rateLimit({ bucket: "auth-login", limit: process.env.APP_ENV === "test" ? 1000 : 10, windowMs: 15 * 60_000 }));
app.use("/api/auth/register", rateLimit({ bucket: "auth-register", limit: process.env.APP_ENV === "test" ? 1000 : 5, windowMs: 60 * 60_000 }));
app.use("/api/auth/email-verification/request", rateLimit({ bucket: "email-verification-request", limit: process.env.APP_ENV === "test" ? 1000 : 5, windowMs: 60 * 60_000 }));
app.use("/api/auth/password-reset/*", rateLimit({ bucket: "password-reset", limit: process.env.APP_ENV === "test" ? 1000 : 5, windowMs: 60 * 60_000 }));
app.use("/api/webhooks/*", rateLimit({ bucket: "webhooks", limit: process.env.APP_ENV === "test" ? 10000 : 60, windowMs: 60_000 }));
app.use("/api/gpu-bridge/worker/*", rateLimit({ bucket: "gpu-worker", limit: 120, windowMs: 60_000 }));
app.get("/api/health", (c) => c.json({ ok: true, service: APP_NAME, status: process.env.APP_ENV || process.env.NODE_ENV || "unknown" }));
app.route("/api/system", system);
app.route("/api/aee", aeeContracts);
app.route("/api/aee/governance", aeeGovernance);
app.route("/api/aee/orchestration", aeeOrchestration);
app.get("/api/inference/status", (c) => {
  const model = modelArtifactSummary();
  const providerEnabled = /^(1|true|yes)$/i.test(process.env.ALLOW_PAID_GPU_EXECUTION || "");
  const runtimeReady = model.validation === "valid" && providerEnabled;
  return c.json({
    ok: true,
    integration: runtimeReady ? "provider_authorized_pending_runtime_validation" : "pending",
    paidExecutionAuthorized: providerEnabled,
    model: {
      id: model.ref,
      revision: model.revision,
      architecture: "axyron_atomic_moe",
      format: model.format,
      runtime: model.runtime,
      initialization: "random",
      training: "checkpoint_verified",
      pretrainedBase: null,
      lineage: "independent",
      artifact: model.artifact,
      artifactConfig: model.validation,
      contextLength: model.contextLength,
      maxTokens: model.maxTokens,
    },
    provider: {
      configured: providerEnabled,
      realAdapter: false,
      lifecycle: "not_validated",
    },
    streaming: "not_validated",
    message: runtimeReady
      ? "Authorized model artifact is configured; real GPU runtime/provider validation is still required. No simulated inference is exposed."
      : "Private inference remains fail-closed until the authorized GPU provider adapter and runtime are validated. No public/demo inference and no simulated responses.",
  });
});
app.get("/api/openapi.json", (c) => c.json(openApiLite));
app.route("/api/auth", auth);
app.route("/api/billing", billing);
app.route("/api/chat", chat);
app.route("/api/inference", inference);
app.route("/api/admin", admin);
app.route("/api/admin/gpu-bridge", gpuBridge);
app.route("/api/gpu-bridge/worker", gpuBridgeWorker);
app.route("/api/webhooks", webhooks);
app.notFound((c) => c.json({ ok: false, error: "not_found", ...(c.res.headers.get("x-request-id") ? { requestId: c.res.headers.get("x-request-id") } : {}) }, 404));
