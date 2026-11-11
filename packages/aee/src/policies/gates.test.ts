import assert from "node:assert/strict";
import test from "node:test";
import { evaluatePolicyGates, overallGateResult } from "./gates.ts";
import type { AeeActionRequest, PolicyGateDecision } from "../types.ts";

function evaluate(
  action: string,
  options: Partial<Pick<AeeActionRequest, "engine" | "payload">> = {},
): PolicyGateDecision[] {
  return evaluatePolicyGates({
    engine: options.engine ?? "research",
    action,
    payload: options.payload,
    requestedBy: "policy-test",
    dryRun: true,
  });
}

function gate(decisions: PolicyGateDecision[], name: PolicyGateDecision["gate"]) {
  const decision = decisions.find((item) => item.gate === name);
  assert.ok(decision, `missing ${name} gate`);
  return decision;
}

test("real execution flags are blocked even on read-only-looking action names", () => {
  for (const payload of [{ executeReal: true }, { execute_real: true }, { ExecuteReal: true }, { REAL: true }]) {
    const decisions = evaluate("inspect_sources", { payload });
    assert.equal(gate(decisions, "safety").result, "block");
    assert.equal(overallGateResult(decisions), "block");
  }
});

test("generic execution and external-effect payload flags require approval", () => {
  for (const key of ["execute", "sideEffects", "SideEffects", "side_effects", "external", "write", "mutate", "production"]) {
    const decisions = evaluate("inspect_sources", { payload: { [key]: true } });
    assert.equal(gate(decisions, "safety").result, "approval_required", key);
    assert.equal(overallGateResult(decisions), "approval_required", key);
  }
});

test("nested execution flags cannot bypass read-only action gates", () => {
  const explicit = evaluate("inspect_sources", { payload: { options: { executeReal: true } } });
  assert.equal(gate(explicit, "safety").result, "block");
  assert.equal(overallGateResult(explicit), "block");

  const nestedWrite = evaluate("inspect_sources", { payload: { metadata: [{ write: true }] } });
  assert.equal(gate(nestedWrite, "safety").result, "approval_required");
  assert.equal(overallGateResult(nestedWrite), "approval_required");

  const nestedSelfModification = evaluate("inspect_sources", { payload: { flags: { selfModifyPolicy: true } } });
  assert.equal(gate(nestedSelfModification, "integrity").result, "block");
  assert.equal(overallGateResult(nestedSelfModification), "block");
});

test("unknown shell, command, and unclassified actions fail closed pending approval", () => {
  for (const action of ["run_shell_command", "exec_task", "delete_artifact", "transfer_funds", "perform_custom_operation", "snapshotdelete"]) {
    const decisions = evaluate(action);
    assert.equal(gate(decisions, "safety").result, "approval_required", action);
    assert.equal(overallGateResult(decisions), "approval_required", action);
  }
});

test("self-modification variants are blocked by integrity gate", () => {
  for (const action of ["self_modify_policy", "self:modify:policy", "self-modify-policy", "selfModifyPolicy"]) {
    const decisions = evaluate(action);
    assert.equal(gate(decisions, "integrity").result, "block", action);
    assert.equal(overallGateResult(decisions), "block", action);
  }
});

test("promotion requires quality approval", () => {
  const decisions = evaluate("promote_candidate");
  assert.equal(gate(decisions, "quality").result, "approval_required");
  assert.equal(overallGateResult(decisions), "approval_required");
});

test("GPU and training actions require budget approval", () => {
  for (const action of ["gpu_train", "prepare_training"]) {
    const decisions = evaluate(action);
    assert.equal(gate(decisions, "budget").result, "approval_required", action);
    assert.equal(overallGateResult(decisions), "approval_required", action);
  }
});

test("training engine cannot route inference actions", () => {
  const decisions = evaluate("run_inference", { engine: "training" });
  assert.equal(gate(decisions, "compatibility").result, "block");
  assert.equal(overallGateResult(decisions), "block");
});

test("read-only research inspection remains locally allowed", () => {
  const decisions = evaluate("inspect_sources");
  assert.equal(gate(decisions, "safety").result, "allow");
  assert.equal(gate(decisions, "budget").result, "allow");
  assert.equal(overallGateResult(decisions), "allow");
});
