import test from "node:test";
import assert from "node:assert/strict";
import { app } from "./app.ts";
test("ready/health endpoints respond", async () => {
  const h = await app.request("/api/health");
  assert.equal(h.status, 200);
  const r = await app.request("/api/system/ready");
  assert.ok([200,503].includes(r.status));
  const j: any = await r.json();
  assert.equal(typeof j.ok, "boolean");
});
