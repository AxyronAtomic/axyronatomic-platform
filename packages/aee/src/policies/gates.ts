import type { AeeActionRequest, PolicyGateDecision } from "../types.ts";

const REAL_SIDE_EFFECT_ACTIONS = new Set([
  "real_training", "start_real_training", "deploy", "real_deploy", "publish", "real_publish",
  "promote_production", "spend_gpu_credits", "modify_production_data", "self_modify_policy",
]);

// Unknown actions that request execution or external mutation must never inherit
// the permissive local/read-only default merely because their name is unfamiliar.
const EXECUTION_INTENT_KEYS = [
  "execute", "side_effects", "external", "write", "mutate", "production",
  "deploy", "publish", "delete", "remove", "transfer", "withdraw", "install",
  "restart", "shutdown", "shell", "command",
] as const;
const EXTERNAL_EFFECT_ACTION = /(^|[_:.-])(exec|execute|shell|command|deploy|publish|delete|remove|transfer|withdraw|write|mutate|install|restart|shutdown)([_:.-]|$)/;
const SELF_MODIFICATION_ACTION = /(^|[_:.-])self[_:.-]?modify([_:.-]|$)/;

function normalizeFlag(key: string): string {
  return key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
}

function collectTruePayloadFlags(value: unknown, flags = new Set<string>(), seen = new WeakSet<object>()): Set<string> {
  if (value === null || typeof value !== "object") return flags;
  if (seen.has(value)) return flags;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const child of value) collectTruePayloadFlags(child, flags, seen);
    return flags;
  }
  for (const [key, child] of Object.entries(value)) {
    if (child === true) flags.add(normalizeFlag(key));
    collectTruePayloadFlags(child, flags, seen);
  }
  return flags;
}

export function evaluatePolicyGates(req: AeeActionRequest): PolicyGateDecision[] {
  const decisions: PolicyGateDecision[] = [];
  const action = req.action.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
  const truePayloadFlags = collectTruePayloadFlags(req.payload || {});
  const explicitReal = REAL_SIDE_EFFECT_ACTIONS.has(action)
    || truePayloadFlags.has("real")
    || truePayloadFlags.has("executereal")
    || truePayloadFlags.has("execute_real")
    || truePayloadFlags.has("real_training")
    || truePayloadFlags.has("real_deploy")
    || truePayloadFlags.has("real_publish")
    || truePayloadFlags.has("spend_gpu_credits");
  const payloadRequestsExecution = EXECUTION_INTENT_KEYS.some((key) => truePayloadFlags.has(key));
  const actionRequestsExternalEffect = EXTERNAL_EFFECT_ACTION.test(action);
  const selfModification = SELF_MODIFICATION_ACTION.test(action)
    || truePayloadFlags.has("self_modify")
    || truePayloadFlags.has("self_modify_policy");
  const readOnly = /^(inspect|read|list|status|snapshot)(?:_|$)/.test(action);
  // Only explicitly read-only action families are locally executable. Any other
  // action is unknown/mutating by default and requires a separate approval path.
  const requiresApproval = !explicitReal && (payloadRequestsExecution || actionRequestsExternalEffect || !readOnly);

  decisions.push({
    gate: "safety",
    result: explicitReal ? "block" : requiresApproval ? "approval_required" : "allow",
    reason: explicitReal ? "real_side_effects_blocked_in_dev"
      : requiresApproval ? "execution_or_external_effect_requires_explicit_approval"
      : "no_real_side_effect_requested",
    immutable: true,
  });
  decisions.push({
    gate: "integrity",
    result: selfModification ? "block" : "allow",
    reason: selfModification ? "self_modification_forbidden" : "immutable_controls_preserved",
    immutable: true,
  });

  const budgetSensitive = action.includes("gpu") || action.includes("train");
  decisions.push({
    gate: "budget",
    result: readOnly && !payloadRequestsExecution && !actionRequestsExternalEffect
      ? "allow" : budgetSensitive ? "approval_required" : requiresApproval ? "approval_required" : "allow",
    reason: readOnly && !payloadRequestsExecution && !actionRequestsExternalEffect
      ? "read_only_no_budget_impact"
      : budgetSensitive ? "gpu_budget_not_authorized_for_real_execution"
      : requiresApproval ? "execution_or_external_effect_requires_approval"
      : "no_budget_impact",
    immutable: true,
  });

  const incompatibleInference = req.engine === "training" && action.includes("inference");
  decisions.push({
    gate: "compatibility",
    result: incompatibleInference ? "block" : "allow",
    reason: incompatibleInference ? "training_engine_cannot_use_commercial_inference_path" : "subsystem_boundary_ok",
    immutable: true,
  });

  const promotion = action.includes("promote");
  decisions.push({
    gate: "quality",
    result: promotion ? "approval_required" : "allow",
    reason: promotion ? "promotion_requires_validated_quality_evidence" : "quality_gate_not_triggered",
    immutable: true,
  });
  decisions.push({
    gate: "approval",
    result: explicitReal || requiresApproval ? "approval_required" : "allow",
    reason: explicitReal || requiresApproval
      ? "admin_authorization_and_real_validation_required"
      : "local_coordinated_action_allowed",
    immutable: true,
  });
  return decisions;
}

export function overallGateResult(decisions: PolicyGateDecision[]) {
  if (decisions.some(d => d.result === "block")) return "block" as const;
  if (decisions.some(d => d.result === "approval_required")) return "approval_required" as const;
  return "allow" as const;
}
