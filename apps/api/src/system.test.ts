import test from "node:test";
import assert from "node:assert/strict";
import { app } from "./app.ts";
import { state } from "./lib/state.ts";
import { authTokens, sessions, users } from "@axyron/db";
import { hashPassword, hashToken, makeToken } from "./lib/auth.ts";
import { randomUUID } from "node:crypto";

function seedAdmin() {
  const email = `admin+${randomUUID()}@example.test`;
  const password = "AdminPassword123!";
  const now = new Date();
  const userId = randomUUID();
  const sessionToken = makeToken();
  state.db.insert(users).values({ id: userId, email, passwordHash: hashPassword(password), role: "admin", status: "active", emailVerifiedAt: now, termsAcceptedAt: now, createdAt: now, updatedAt: now }).run();
  state.db.insert(authTokens).values({ id: randomUUID(), userId, kind: "email_verify", tokenHash: hashToken(makeToken()), expiresAt: new Date(now.getTime() + 3600_000), usedAt: now, createdAt: now }).run();
  state.db.insert(sessions).values({ id: randomUUID(), userId, tokenHash: hashToken(sessionToken), expiresAt: new Date(now.getTime() + 3600_000), createdAt: now }).run();
  return { token: sessionToken };
}

test("system live is healthy and returns request correlation", async () => {
  const response = await app.request("/api/system/live", { headers: { "x-request-id": "fixed-live-req-1234" } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-request-id"), "fixed-live-req-1234");
  const body = await response.json() as any;
  assert.equal(body.ok, true);
  assert.equal(body.live, true);
  assert.equal(typeof body.timestamp, "string");
  assert.equal(typeof body.uptimeSec, "number");
  assert.equal(typeof body.version, "string");
});

test("system status requires admin auth and reports runtime metadata without secrets", async () => {
  const unauth = await app.request("/api/system/status");
  assert.equal(unauth.status, 401);
  const { token } = seedAdmin();
  const response = await app.request("/api/system/status", { headers: { authorization: `Bearer ${token}` } });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("x-request-id") || "", /^[A-Za-z0-9._:-]{8,}/);
  const body = await response.json() as any;
  assert.equal(body.ok, true);
  assert.equal(typeof body.env, "string");
  assert.ok(["sqlite", "postgres"].includes(String(body.dbMode)));
  assert.equal(typeof body.pid, "number");
  assert.equal(typeof body.uptimeSec, "number");
  assert.ok(!JSON.stringify(body).toLowerCase().includes("secret"));
  assert.ok(!JSON.stringify(body).toLowerCase().includes("token"));
});

test("system readiness reports a structured database state and correlation", async () => {
  const response = await app.request("/api/system/ready");
  assert.ok([200, 503].includes(response.status));
  assert.match(response.headers.get("x-request-id") || "", /^[A-Za-z0-9._:-]{8,}/);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.ok((response.headers.get("content-security-policy") || "").includes("default-src 'none'"));
  const body = await response.json() as { ok?: unknown; ready?: unknown; checks?: { database?: unknown; dbMode?: unknown } };
  assert.equal(typeof body.ok, "boolean");
  assert.equal(typeof body.ready, "boolean");
  assert.ok(["ok", "unavailable"].includes(String(body.checks?.database)));
  assert.ok(["sqlite", "postgres"].includes(String(body.checks?.dbMode)));
});

test("system metrics requires admin auth and exposes safe aggregate counters only", async () => {
  const unauth = await app.request("/api/system/metrics");
  assert.equal(unauth.status, 401);
  const { token } = seedAdmin();
  const response = await app.request("/api/system/metrics", { headers: { authorization: `Bearer ${token}` } });
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.ok, true);
  assert.equal(typeof body.metrics?.requestsTotal, "number");
  assert.equal(typeof body.metrics?.errorsTotal, "number");
  assert.equal(typeof body.metrics?.requestDurationMs?.avg, "number");
  assert.ok(body.metrics?.requestsByStatusClass && typeof body.metrics.requestsByStatusClass === "object");
  const serialized = JSON.stringify(body);
  assert.ok(!serialized.includes("token"));
  assert.ok(!serialized.includes("password"));
  assert.ok(!serialized.includes("/api/auth/login"));
});
