import test from "node:test";
import assert from "node:assert/strict";
import { annualCreditGrantBlocked } from "./billing-policy.ts";

test("blocks positive annual credit grants until monthly allocation exists", () => {
  assert.equal(annualCreditGrantBlocked("year", 1), true);
  assert.equal(annualCreditGrantBlocked("YEAR", 250), true);
});

test("allows annual plans with zero included credits", () => {
  assert.equal(annualCreditGrantBlocked("year", 0), false);
});

test("does not block monthly subscription credit grants", () => {
  assert.equal(annualCreditGrantBlocked("month", 250), false);
});

test("does not classify invalid credit quantities as a positive grant", () => {
  assert.equal(annualCreditGrantBlocked("year", -1), false);
  assert.equal(annualCreditGrantBlocked("year", 1.5), false);
});
