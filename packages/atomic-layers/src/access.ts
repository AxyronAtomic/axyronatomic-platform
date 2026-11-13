import { decision, type LayerDecision, type LayerRequest } from "./types.ts";

const DEFAULT_PERMISSIONS: Record<string, readonly string[]> = {
  "prompt.compose": ["operator", "service"],
  "rag.query": ["operator", "service"],
  "tool.call": ["operator", "service"],
  "route.task": ["operator", "service"],
  "cache.get": ["operator", "service"],
  "cache.put": ["operator", "service"],
  "observe.emit": ["operator", "service"],
};

export class AccessLayer {
  constructor(
    private readonly permissions: Record<string, readonly string[]> = DEFAULT_PERMISSIONS,
    private readonly identities: Record<string, readonly string[]> = {},
  ) {}

  check(request: LayerRequest): LayerDecision {
    if (!request.actorId.trim()) return decision("ACCESOS", "DENIED", "actor_id_required");
    const known = this.identities[request.actorId];
    if (known && !request.roles.every(role => known.includes(role))) {
      return decision("ACCESOS", "DENIED", "actor_role_claim_not_registered");
    }
    const allowed = this.permissions[request.action];
    if (!allowed) return decision("ACCESOS", "DENIED", "action_not_permitted_by_default");
    if (!request.roles.some(role => allowed.includes(role))) {
      return decision("ACCESOS", "DENIED", "actor_role_not_permitted");
    }
    return decision("ACCESOS", "OK", "access_granted", {
      action: request.action, roles: [...request.roles].sort(), defaultDeny: true,
    });
  }
}
