import { Hono } from "hono";
import { cors } from "hono/cors";
import { APP_NAME } from "@axyron/shared";
import { auth } from "./routes/auth.ts";
import { billing } from "./routes/billing.ts";
import { chat } from "./routes/chat.ts";
import { admin } from "./routes/admin.ts";
import { webhooks } from "./routes/webhooks.ts";

export const app = new Hono();
app.use("/api/*", cors());
app.get("/api/health", (c) => c.json({ ok: true, service: APP_NAME, status: "development" }));
app.get("/api/inference/status", (c) => c.json({ ok: true, integration: "pending", message: "AXYRON ATOMIC 2 private inference is not connected. No public/demo inference." }));
app.route("/api/auth", auth);
app.route("/api/billing", billing);
app.route("/api/chat", chat);
app.route("/api/admin", admin);
app.route("/api/webhooks", webhooks);
app.notFound((c) => c.json({ ok: false, error: "not_found" }, 404));
