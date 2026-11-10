import test from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { fixedWindow, rateLimit, resetLocalRateLimitStateForTests } from "./rate-limit.ts";

test("fixed window aligns timestamps to deterministic window boundaries", () => {
  assert.equal(fixedWindow(0, 60_000), 0);
  assert.equal(fixedWindow(59_999, 60_000), 0);
  assert.equal(fixedWindow(60_000, 60_000), 60_000);
  assert.equal(fixedWindow(121_234, 60_000), 120_000);
});

test("local development/test limiter blocks requests above the configured threshold", async () => {
  const previous = process.env.APP_ENV;
  process.env.APP_ENV = "test";
  resetLocalRateLimitStateForTests();
  const app = new Hono();
  app.get("/limited", rateLimit({ bucket: "rate-limit-test", limit: 2, windowMs: 60_000 }), (c) => c.json({ ok: true }));
  try {
    assert.equal((await app.request("/limited")).status, 200);
    assert.equal((await app.request("/limited")).status, 200);
    const blocked = await app.request("/limited");
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get("retry-after") !== null, true);
  } finally {
    resetLocalRateLimitStateForTests();
    if (previous === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = previous;
  }
});

test("production fails closed when a shared PostgreSQL limiter is unavailable", async () => {
  const previous = process.env.APP_ENV;
  process.env.APP_ENV = "production";
  const app = new Hono();
  app.get("/limited", rateLimit({ bucket: "rate-limit-production-test", limit: 2, windowMs: 60_000 }), (c) => c.json({ ok: true }));
  try {
    const response = await app.request("/limited");
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, "rate_limit_store_unavailable");
  } finally {
    if (previous === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = previous;
  }
});
