import test from "node:test";
import assert from "node:assert/strict";
import { fixedWindow, resetLocalRateLimitStateForTests } from "./rate-limit.ts";

test("fixed window aligns timestamps to deterministic window boundaries", () => {
  assert.equal(fixedWindow(0, 60_000), 0);
  assert.equal(fixedWindow(59_999, 60_000), 0);
  assert.equal(fixedWindow(60_000, 60_000), 60_000);
  assert.equal(fixedWindow(121_234, 60_000), 120_000);
});

test("local rate-limit test state can be reset between isolated tests", () => {
  assert.equal(typeof resetLocalRateLimitStateForTests, "function");
  resetLocalRateLimitStateForTests();
});
