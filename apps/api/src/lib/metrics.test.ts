import test from "node:test";
import assert from "node:assert/strict";
import { getMetricsSnapshot, recordRequestMetric, resetMetricsForTests } from "./metrics.ts";

test("metrics aggregate requests without sensitive labels", () => {
  resetMetricsForTests();
  recordRequestMetric({ status: 200, durationMs: 10 });
  recordRequestMetric({ status: 401, durationMs: 5 });
  recordRequestMetric({ status: 503, durationMs: 20 });
  const snap = getMetricsSnapshot();
  assert.equal(snap.requestsTotal, 3);
  assert.equal(snap.errorsTotal, 1);
  assert.equal(snap.requestsByStatusClass["2xx"], 1);
  assert.equal(snap.requestsByStatusClass["4xx"], 1);
  assert.equal(snap.requestsByStatusClass["5xx"], 1);
  assert.equal(snap.requestDurationMs.max, 20);
  assert.ok(snap.requestDurationMs.avg > 0);
  assert.equal(typeof snap.startedAt, "string");
  const serialized = JSON.stringify(snap);
  assert.ok(!serialized.includes("/api/"));
  assert.ok(!serialized.includes("email"));
});
