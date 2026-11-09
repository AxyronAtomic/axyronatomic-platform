import test from "node:test";
import assert from "node:assert/strict";
import { PLATFORM_ROUTES, type PlatformRoute } from "@axyron/shared";

test("web smoke has required routes", () => {
  const required: PlatformRoute[] = ["/", "/login", "/chat", "/pricing", "/admin"];
  for (const r of required) {
    assert.ok(PLATFORM_ROUTES.includes(r));
  }
});
