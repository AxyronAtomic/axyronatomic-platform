import test from "node:test";
import assert from "node:assert/strict";
import { app } from "./app.ts";

test("system readiness reports a structured database state", async () => {
  const response = await app.request("/api/system/ready");
  assert.ok([200, 503].includes(response.status));
  const body = await response.json() as { ok?: unknown; ready?: unknown; checks?: { database?: unknown } };
  assert.equal(typeof body.ok, "boolean");
  assert.equal(typeof body.ready, "boolean");
  assert.ok(["ok", "unavailable"].includes(String(body.checks?.database)));
});
