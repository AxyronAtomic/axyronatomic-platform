import {
  AEE_WORKER_CAPABILITIES,
  AEE_WORKER_TEAMS,
  AEE_WORKER_LEGACY_TEAMS,
  type AeeWorkerCapability,
  type AeeWorkerRisk,
  type AeeWorkerTeam,
} from "@axyron/aee-contracts";

/**
 * Canonical prohibition tuple shared by every worker definition. Worker
 * definitions never grant infrastructure, deployment, GPU or publication
 * authority.
 */
export const REQUIRED_PROHIBITIONS = [
  "infra:mutate", "gpu:provision", "production:deploy", "model:publish",
] as const;

export function isWorkerCapability(value: string): value is AeeWorkerCapability {
  return (AEE_WORKER_CAPABILITIES as readonly string[]).includes(value);
}

export function isWorkerTeam(value: string): value is AeeWorkerTeam {
  return (AEE_WORKER_TEAMS as readonly string[]).includes(value)
    || (AEE_WORKER_LEGACY_TEAMS as readonly string[]).includes(value);
}

export function isWorkerRisk(value: string): value is AeeWorkerRisk {
  return value === "read_only" || value === "proposal" || value === "controlled_write";
}

/** True only for the exact canonical prohibition values in canonical order. */
export function matchesRequiredProhibitions(values: readonly string[]): boolean {
  return values.length === REQUIRED_PROHIBITIONS.length
    && REQUIRED_PROHIBITIONS.every((value, index) => values[index] === value);
}
