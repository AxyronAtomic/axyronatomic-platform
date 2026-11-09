import { Hono } from "hono";
import { APP_NAME } from "@axyron/shared";

export const app = new Hono();

app.get("/api/health", (c) =>
  c.json({ ok: true, service: APP_NAME, status: "development" }),
);

app.get("/api/inference/status", (c) =>
  c.json({
    ok: true,
    integration: "pending",
    message:
      "AXYRON ATOMIC 2 private inference is not connected yet. No public/demo inference is available.",
  }),
);

app.notFound((c) =>
  c.json({ ok: false, error: "not_found" }, 404),
);
