/**
 * AXYRON Compute feature gates.
 *
 * Every new Compute execution surface is fail-closed. The enrollment API and
 * administrative model registry remain available because they do not execute
 * workloads; worker traffic and the user-facing model catalogue require both
 * the master flag and their specific flag.
 */
function truthy(value: string | undefined): boolean {
  return /^(1|true|yes)$/i.test(value || "");
}

export function computeEnabled(): boolean {
  return truthy(process.env.AXYRON_COMPUTE_ENABLED);
}

export function computeWorkerApiEnabled(): boolean {
  return computeEnabled() && truthy(process.env.AXYRON_COMPUTE_WORKER_API_ENABLED);
}

export function computeModelRegistryEnabled(): boolean {
  return computeEnabled() && truthy(process.env.AXYRON_COMPUTE_MODEL_REGISTRY_ENABLED);
}

export function computeHeartbeatOnlineWindowMs(): number {
  return 2 * 60_000;
}

export function computeCredentialTtlMs(): number {
  const raw = Number(process.env.AXYRON_COMPUTE_CREDENTIAL_TTL_DAYS ?? 90);
  const days = Number.isFinite(raw) ? Math.min(365, Math.max(1, Math.floor(raw))) : 90;
  return days * 24 * 60 * 60_000;
}
