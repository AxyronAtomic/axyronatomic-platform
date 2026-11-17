import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";

process.env.DATABASE_PATH = `/tmp/opencode/axyron-corr-${randomUUID()}.sqlite`;
process.env.APP_ENV = "test";
process.env.EXPOSE_DEV_AUTH_TOKENS = "true";
try { fs.unlinkSync(process.env.DATABASE_PATH); } catch {}

const { app } = await import("../app.ts");

test("auth middleware includes request id on unauthorized responses", async () => {
  const res = await app.request("/api/auth/me", { headers: { "x-request-id": "auth-err-req-12345" } });
  assert.equal(res.status, 401);
  assert.equal(res.headers.get("x-request-id"), "auth-err-req-12345");
  const body = await res.json() as any;
  assert.equal(body.ok, false);
  assert.equal(body.error, "unauthorized");
  assert.equal(body.requestId, "auth-err-req-12345");
});

test("protected route generates request id when missing", async () => {
  const res = await app.request("/api/auth/me");
  assert.equal(res.status, 401);
  const rid = res.headers.get("x-request-id") || "";
  assert.match(rid, /^[A-Za-z0-9._:-]{8,}/);
  const body = await res.json() as any;
  assert.equal(body.requestId, rid);
});
