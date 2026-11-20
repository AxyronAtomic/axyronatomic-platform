import test from "node:test";
import assert from "node:assert/strict";
import {
  AeeOperationReplayConflict,
  assertAeeOperationReplayCompatible,
  type AeeOperationReceiptRecord,
} from "../src/composite-transaction.ts";

const receipt: AeeOperationReceiptRecord = {
  id: "receipt-1",
  actorId: "actor-1",
  cycleId: "cycle-1",
  action: "cycle_advance",
  stepKey: "step-1",
  idempotencyKey: "idem-1",
  requestHash: "a".repeat(64),
  authorizationBindingHash: "b".repeat(64),
  status: "committed",
  cycleVersion: 4,
  transitionId: "transition-1",
  result: { state: "researching" },
  createdAt: new Date("2026-11-12T00:00:00.000Z"),
};

const identity = {
  actorId: receipt.actorId,
  cycleId: receipt.cycleId,
  action: receipt.action,
  stepKey: receipt.stepKey,
  idempotencyKey: receipt.idempotencyKey,
  requestHash: receipt.requestHash,
  authorizationBindingHash: receipt.authorizationBindingHash,
};

test("an exact immutable operation identity reuses its existing receipt", () => {
  assert.equal(assertAeeOperationReplayCompatible(receipt, identity), receipt);
});

test("a replay with any changed immutable binding fails closed", () => {
  for (const field of Object.keys(identity) as (keyof typeof identity)[]) {
    const changed = { ...identity, [field]: `${identity[field]}-changed` };
    assert.throws(
      () => assertAeeOperationReplayCompatible(receipt, changed),
      (error: unknown) => error instanceof AeeOperationReplayConflict
        && error.code === "aee_operation_replay_conflict",
      `expected ${field} mismatch to be rejected`,
    );
  }
});

test("authorization binding presence and absence cannot be substituted on replay", () => {
  const unauthenticatedReceipt = { ...receipt, authorizationBindingHash: null };
  const unauthenticatedIdentity = { ...identity, authorizationBindingHash: null };
  assert.equal(
    assertAeeOperationReplayCompatible(unauthenticatedReceipt, unauthenticatedIdentity),
    unauthenticatedReceipt,
  );
  assert.throws(
    () => assertAeeOperationReplayCompatible(receipt, unauthenticatedIdentity),
    AeeOperationReplayConflict,
  );
  assert.throws(
    () => assertAeeOperationReplayCompatible(unauthenticatedReceipt, identity),
    AeeOperationReplayConflict,
  );
});

test("replay validation does not mutate the receipt", () => {
  const before = structuredClone(receipt);
  assertAeeOperationReplayCompatible(receipt, identity);
  assert.deepEqual(receipt, before);
});
