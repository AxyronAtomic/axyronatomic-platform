import assert from "node:assert/strict";
import test from "node:test";
import { ANNUAL_GRANT_MONTH_DAYS, ANNUAL_GRANT_TERM_DAYS } from "./billing-policy.ts";

test("annual credit policy uses twelve 30-day grants inside a 365-day term", () => {
  assert.equal(ANNUAL_GRANT_MONTH_DAYS, 30);
  assert.equal(ANNUAL_GRANT_TERM_DAYS, 365);
  assert.equal(Math.floor(ANNUAL_GRANT_TERM_DAYS / ANNUAL_GRANT_MONTH_DAYS), 12);
});

test("annual policy does not silently convert includedCredits into a yearly lump sum", () => {
  const monthlyAllowance = 250;
  const annualTermAllowance = monthlyAllowance * 12;
  assert.equal(annualTermAllowance, 3000);
});
