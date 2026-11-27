import test from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { fixedWindow, rateLimit, resetLocalRateLimitStateForTests, trustedClientAddress } from "./rate-limit.ts";

test("fixed window aligns timestamps to deterministic window boundaries", () => {
  assert.equal(fixedWindow(0, 60_000), 0);
  assert.equal(fixedWindow(59_999, 60_000), 0);
  assert.equal(fixedWindow(60_000, 60_000), 60_000);
  assert.equal(fixedWindow(121_234, 60_000), 120_000);
});

test("local development/test limiter blocks requests above the configured threshold", async () => {
  const previous = process.env.APP_ENV;
  const previousTrust = process.env.TRUST_PROXY_HEADERS;
  process.env.APP_ENV = "test";
  delete process.env.TRUST_PROXY_HEADERS;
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
    if (previousTrust === undefined) delete process.env.TRUST_PROXY_HEADERS;
    else process.env.TRUST_PROXY_HEADERS = previousTrust;
  }
});

test("production refuses a shared unknown client identity when trusted proxy headers are disabled", async () => {
  const previous = process.env.APP_ENV;
  const previousTrust = process.env.TRUST_PROXY_HEADERS;
  process.env.APP_ENV = "production";
  delete process.env.TRUST_PROXY_HEADERS;
  const app = new Hono();
  app.get("/limited", rateLimit({ bucket: "rate-limit-production-identity", limit: 2, windowMs: 60_000 }), (c) => c.json({ ok: true }));
  try {
    const response = await app.request("/limited");
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, "rate_limit_client_identity_unavailable");
  } finally {
    if (previous === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = previous;
    if (previousTrust === undefined) delete process.env.TRUST_PROXY_HEADERS;
    else process.env.TRUST_PROXY_HEADERS = previousTrust;
  }
});

test("trusted proxy flag accepts the same truthy values as production configuration", async () => {
  const previous = process.env.APP_ENV;
  const previousTrust = process.env.TRUST_PROXY_HEADERS;
  process.env.APP_ENV = "test";
  process.env.TRUST_PROXY_HEADERS = "yes";
  resetLocalRateLimitStateForTests();
  const app = new Hono();
  app.get("/identity", rateLimit({ bucket: "rate-limit-truthy-proxy", limit: 10, windowMs: 60_000 }), (c) => c.json({ ok: true }));
  try {
    const response = await app.request("/identity", { headers: { "x-forwarded-for": "198.51.100.7" } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-ratelimit-remaining"), "9");
  } finally {
    resetLocalRateLimitStateForTests();
    if (previous === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = previous;
    if (previousTrust === undefined) delete process.env.TRUST_PROXY_HEADERS;
    else process.env.TRUST_PROXY_HEADERS = previousTrust;
  }
});

test("production fails closed when a shared PostgreSQL limiter is unavailable", async () => {
  const previous = process.env.APP_ENV;
  const previousTrust = process.env.TRUST_PROXY_HEADERS;
  process.env.APP_ENV = "production";
  process.env.TRUST_PROXY_HEADERS = "true";
  const app = new Hono();
  app.get("/limited", rateLimit({ bucket: "rate-limit-production-test", limit: 2, windowMs: 60_000 }), (c) => c.json({ ok: true }));
  try {
    const response = await app.request("/limited", { headers: { "cf-connecting-ip": "192.0.2.10" } });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, "rate_limit_store_unavailable");
  } finally {
    if (previous === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = previous;
    if (previousTrust === undefined) delete process.env.TRUST_PROXY_HEADERS;
    else process.env.TRUST_PROXY_HEADERS = previousTrust;
  }
});

test("trusted client address rejects CR/LF and accepts a plain address", () => {
  const prevTrust = process.env.TRUST_PROXY_HEADERS;
  const prevSecret = process.env.EDGE_ORIGIN_SECRET;
  process.env.TRUST_PROXY_HEADERS = "true";
  delete process.env.EDGE_ORIGIN_SECRET;
  const ctx = (value: string) => ({ req: { header: (name: string) => name === "cf-connecting-ip" ? value : undefined } });
  try {
    assert.equal(trustedClientAddress(ctx("203.0.113.7")), "203.0.113.7");
    assert.equal(trustedClientAddress(ctx("203.0.113.7\r\nset-cookie: x")), null);
    assert.equal(trustedClientAddress(ctx("203.0.113.7\nset-cookie: x")), null);
  } finally {
    if (prevTrust === undefined) delete process.env.TRUST_PROXY_HEADERS; else process.env.TRUST_PROXY_HEADERS = prevTrust;
    if (prevSecret === undefined) delete process.env.EDGE_ORIGIN_SECRET; else process.env.EDGE_ORIGIN_SECRET = prevSecret;
  }
});
