import test from "node:test";
import assert from "node:assert/strict";
import { app } from "./app.ts";

test("health", async () => {
  const res = await app.request("/api/health");
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
});

test("inference status is pending and honest", async () => {
  const res = await app.request("/api/inference/status");
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.integration, "pending");
});
