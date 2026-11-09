import type { AeeActionRequest, PolicyGateDecision } from "../types.ts";

const REAL_SIDE_EFFECT_ACTIONS = new Set([
  "real_training", "start_real_training", "deploy", "real_deploy", "publish", "real_publish",
  "promote_production", "spend_gpu_credits", "modify_production_data", "self_modify_policy",
]);

export function evaluatePolicyGates(req: AeeActionRequest): PolicyGateDecision[] {
  const decisions: PolicyGateDecision[] = [];
  const action = req.action.toLowerCase();
  const payload = req.payload || {};
  const wantsReal = REAL_SIDE_EFFECT_ACTIONS.has(action) || payload.real === true || payload.executeReal === true;

  decisions.push({ gate: "safety", result: wantsReal ? "block" : "allow", reason: wantsReal ? "real_side_effects_blocked_in_dev" : "no_real_side_effect_requested", immutable: true });
  decisions.push({ gate: "integrity", result: action.includes("self_modify") ? "block" : "allow", reason: action.includes("self_modify") ? "self_modification_forbidden" : "immutable_controls_preserved", immutable: true });
  const readOnly = /^(inspect_|read_|list_|status_|snapshot)/.test(action);
  decisions.push({ gate: "budget", result: readOnly ? "allow" : (action.includes("gpu") || action.includes("train") ? "approval_required" : "allow"), reason: readOnly ? "read_only_no_budget_impact" : (action.includes("gpu") || action.includes("train") ? "gpu_budget_not_authorized_for_real_execution" : "no_budget_impact"), immutable: true });
  decisions.push({ gate: "compatibility", result: req.engine === "training" && action.includes("inference") ? "block" : "allow", reason: req.engine === "training" && action.includes("inference") ? "training_engine_cannot_use_commercial_inference_path" : "subsystem_boundary_ok", immutable: true });
  decisions.push({ gate: "quality", result: action.includes("promote") ? "approval_required" : "allow", reason: action.includes("promote") ? "promotion_requires_validated_quality_evidence" : "quality_gate_not_triggered", immutable: true });
  decisions.push({ gate: "approval", result: wantsReal ? "approval_required" : "allow", reason: wantsReal ? "admin_authorization_and_real_validation_required" : "local_coordinated_action_allowed", immutable: true });
  return decisions;
}

export function overallGateResult(decisions: PolicyGateDecision[]) {
  if (decisions.some(d => d.result === "block")) return "block" as const;
  if (decisions.some(d => d.result === "approval_required")) return "approval_required" as const;
  return "allow" as const;
}
