import test from "node:test";
import assert from "node:assert/strict";
import edge from "./edge-app.ts";

test("Edge health endpoint does not require Node runtime bindings", async () => {
  const response = await edge.request("https://edge.example/api/health", {}, {});
  assert.equal(response.status, 200);
  const body = await response.json() as { runtime: string; nodeApiConfigured: boolean };
  assert.equal(body.runtime, "edge");
  assert.equal(body.nodeApiConfigured, false);
});

test("Edge gateway fails closed when Node API origin is absent", async () => {
  const response = await edge.request("https://edge.example/api/account", {}, {});
  assert.equal(response.status, 503);
  assert.equal((await response.json() as { error: string }).error, "node_api_origin_not_configured");
});

test("Edge gateway rejects non-HTTPS upstream origins", async () => {
  const response = await edge.request("https://edge.example/api/account", {}, { NODE_API_ORIGIN: "http://api.example" });
  assert.equal(response.status, 500);
  assert.equal((await response.json() as { error: string }).error, "node_api_origin_invalid");
});
