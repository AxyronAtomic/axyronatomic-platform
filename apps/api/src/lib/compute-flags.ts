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

/**
 * Job queue and scheduler. Disabled by default. Worker job polling and
 * administrative job enqueue/cancel are fail-closed until this flag is on.
 */
export function computeJobsEnabled(): boolean {
  return computeEnabled() && truthy(process.env.AXYRON_COMPUTE_JOBS_ENABLED);
}

/**
 * Verified artifact manifests. Disabled by default. The scheduler will not
 * assign a job unless this flag is on and the model has a verified artifact
 * matching its declared SHA-256 and size.
 */
export function computeArtifactsEnabled(): boolean {
  return computeEnabled() && truthy(process.env.AXYRON_COMPUTE_ARTIFACTS_ENABLED);
}

/**
 * User-facing job enqueue. Disabled by default and separate from the admin
 * enqueue path. A user job is only accepted when the Free quota policy is
 * configured; there is no implicit fallback to paid execution.
 */
export function computeUserJobsEnabled(): boolean {
  return computeEnabled() && truthy(process.env.AXYRON_COMPUTE_USER_JOBS_ENABLED);
}

/**
 * Free-plan daily/monthly quotas. Disabled by default. Limits are read from
 * AXYRON_COMPUTE_FREE_DAILY_JOBS and AXYRON_COMPUTE_FREE_MONTHLY_JOBS; there
 * are no invented defaults.
 */
export function computeFreeQuotaEnabled(): boolean {
  return computeEnabled() && truthy(process.env.AXYRON_COMPUTE_FREE_QUOTA_ENABLED);
}

/**
 * Internal Compute Credits ledger. Disabled by default. It never reads or
 * writes the commercial credit_ledger and never creates spendable balances
 * without an explicit administrative credit action.
 */
export function computeCreditsEnabled(): boolean {
  return computeEnabled() && truthy(process.env.AXYRON_COMPUTE_CREDITS_ENABLED);
}

export function computeHeartbeatOnlineWindowMs(): number {
  return 2 * 60_000;
}

/** Short lease window: workers must renew before it expires or the job is requeued. */
export function computeLeaseTtlMs(): number {
  const raw = Number(process.env.AXYRON_COMPUTE_LEASE_TTL_SECONDS ?? 120);
  const seconds = Number.isFinite(raw) ? Math.min(3600, Math.max(30, Math.floor(raw))) : 120;
  return seconds * 1000;
}

export function computeCredentialTtlMs(): number {
  const raw = Number(process.env.AXYRON_COMPUTE_CREDENTIAL_TTL_DAYS ?? 90);
  const days = Number.isFinite(raw) ? Math.min(365, Math.max(1, Math.floor(raw))) : 90;
  return days * 24 * 60 * 60_000;
}
