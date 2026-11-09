import test from "node:test";
import assert from "node:assert/strict";
import { APP_BASE_URL, APP_NAME, PLATFORM_ROUTES } from "./index.ts";

test("shared constants", () => {
  assert.equal(APP_NAME, "AXYRON ATOMIC");
  assert.equal(APP_BASE_URL, "https://axyronatomic.com");
  assert.ok(PLATFORM_ROUTES.includes("/chat"));
  assert.ok(PLATFORM_ROUTES.includes("/admin"));
});
