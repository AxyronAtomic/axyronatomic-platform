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
import { rateLimit } from "./middleware/rate-limit.ts";

export const app = new Hono();
app.use("/api/*", async (c, next) => {
  c.header("x-content-type-options", "nosniff");
  c.header("x-frame-options", "DENY");
  c.header("referrer-policy", "no-referrer");
  await next();
});
const corsOrigin = process.env.CORS_ORIGIN || (process.env.APP_ENV === "production" ? "https://axyronatomic.com" : "*");
app.use("/api/*", cors({ origin: corsOrigin, allowHeaders: ["authorization", "content-type", "x-qvapay-signature", "x-signature", "x-qvapay-timestamp"], allowMethods: ["GET", "POST", "OPTIONS"] }));
app.use("/api/*", rateLimit({ bucket: "api", limit: process.env.APP_ENV === "test" ? 10000 : 300, windowMs: 60_000 }));
app.use("/api/auth/login", rateLimit({ bucket: "auth-login", limit: process.env.APP_ENV === "test" ? 1000 : 10, windowMs: 15 * 60_000 }));
app.use("/api/auth/register", rateLimit({ bucket: "auth-register", limit: process.env.APP_ENV === "test" ? 1000 : 5, windowMs: 60 * 60_000 }));
app.use("/api/auth/password-reset/*", rateLimit({ bucket: "password-reset", limit: process.env.APP_ENV === "test" ? 1000 : 5, windowMs: 60 * 60_000 }));
app.use("/api/webhooks/*", rateLimit({ bucket: "webhooks", limit: process.env.APP_ENV === "test" ? 10000 : 60, windowMs: 60_000 }));
app.use("/api/gpu-bridge/worker/*", rateLimit({ bucket: "gpu-worker", limit: 120, windowMs: 60_000 }));
app.get("/api/health", (c) => c.json({ ok: true, service: APP_NAME, status: "development" }));
app.route("/api/system", system);
app.route("/api/aee", aeeContracts);
app.route("/api/aee/governance", aeeGovernance);
app.get("/api/inference/status", (c) => c.json({
  ok: true,
  integration: (process.env.RUNPOD_API_KEY && process.env.RUNPOD_ENDPOINT_ID) ? "configured" : "pending",
  paidExecutionAuthorized: /^(1|true|yes)$/i.test(process.env.ALLOW_PAID_GPU_EXECUTION || ""),
  model: {
    id: "AxyronAtomic/AXYRON-ATOMIC-Autonomous-Evolution-Engine",
    architecture: "native_scaffold",
    initialization: "random_required",
    training: "not_trained",
    pretrainedBase: null,
    lineage: "independent",
  },
  streaming: "not_validated",
  message: "Private inference requires authorized provider endpoint + ALLOW_PAID_GPU_EXECUTION. No public/demo inference.",
}));
app.get("/api/openapi.json", (c) => c.json(openApiLite));
app.route("/api/auth", auth);
app.route("/api/billing", billing);
app.route("/api/chat", chat);
app.route("/api/inference", inference);
app.route("/api/admin", admin);
app.route("/api/admin/gpu-bridge", gpuBridge);
app.route("/api/gpu-bridge/worker", gpuBridgeWorker);
app.route("/api/webhooks", webhooks);
app.notFound((c) => c.json({ ok: false, error: "not_found" }, 404));
