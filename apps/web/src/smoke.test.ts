import test from "node:test";
import assert from "node:assert/strict";
import { PLATFORM_ROUTES, type PlatformRoute } from "@axyron/shared";

test("web smoke has required routes", () => {
  const required: PlatformRoute[] = ["/", "/login", "/chat", "/pricing", "/admin"];
  for (const r of required) {
    assert.ok(PLATFORM_ROUTES.includes(r));
  }
});

import { readFileSync } from "node:fs";
test("SEO assets exist and sitemap lists public routes", () => {
  const read = (f: string) => readFileSync(new URL(`../public/${f}`, import.meta.url), "utf8");
  assert.match(read("robots.txt"), /Sitemap: https:\/\/axyronatomic\.com\/sitemap\.xml/);
  assert.match(read("sitemap.xml"), /<loc>https:\/\/axyronatomic\.com\/pricing<\/loc>/);
  assert.match(read("favicon.svg"), /<svg/);
});
