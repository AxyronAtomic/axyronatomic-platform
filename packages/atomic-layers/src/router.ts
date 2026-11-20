import { decision, requireText, type LayerDecision, type LayerRequest } from "./types.ts";

const FORBIDDEN = new Set(["training.start", "training.resume", "gpu.provision", "gpu.spend", "source.approve"]);

export class RouterLayer {
  private readonly targets: Set<string>;
  constructor(targets: readonly string[] = ["aee"]) {
    if (targets.length === 0 || targets.some(target => !target)) throw new Error("router_targets_required");
    this.targets = new Set(targets);
  }

  evaluate(request: LayerRequest): LayerDecision {
    if (request.action !== "route.task") return decision("ROUTER", "SKIP", "action_not_handled");
    if (FORBIDDEN.has(request.action)) return decision("ROUTER", "DENIED", "route_target_prohibited");
    try {
      const task = requireText(request.payload.task, "route_task");
      const requested = request.payload.target ?? "aee";
      if (typeof requested !== "string" || !this.targets.has(requested)) {
        return decision("ROUTER", "DENIED", "route_target_not_authorized", { requested, allowed: [...this.targets].sort() });
      }
      return decision("ROUTER", "OK", "task_routed", { task, target: requested, externalProvider: false });
    } catch (error) {
      return decision("ROUTER", "BLOCKED", errorMessage(error));
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
