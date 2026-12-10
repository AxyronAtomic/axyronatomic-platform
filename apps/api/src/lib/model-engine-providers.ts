import type { ProviderDescriptor } from "@axyron/ai-model-engine";

/**
 * BYOK provider allowlist for the AXYRON AI Model Engine.
 *
 * The list is supplied by operators through `MODEL_ENGINE_BYOK_PROVIDERS`
 * (comma-separated provider identifiers). It is fail-closed: with no env value
 * the allowlist is empty and every provider is rejected.
 *
 * These descriptors are catalog/marketing metadata only. No adapter exists yet,
 * so every provider is reported as `configured_unverified`; nothing is ever
 * labelled `verified` here.
 */

const PROVIDER_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

function parseProviderList(raw: string | undefined): string[] {
  const seen = new Set<string>();
  const providers: string[] = [];
  for (const token of String(raw ?? "").split(",")) {
    const providerId = token.trim();
    if (!providerId || !PROVIDER_ID_PATTERN.test(providerId)) continue;
    if (seen.has(providerId)) continue;
    seen.add(providerId);
    providers.push(providerId);
  }
  return providers;
}

/** Allowlisted provider identifiers in configured order. Empty by default. */
export function getModelEngineByokProviderIds(): string[] {
  return parseProviderList(process.env.MODEL_ENGINE_BYOK_PROVIDERS);
}

/** Exact, case-sensitive allowlist check. Unknown providers are denied. */
export function isModelEngineByokProviderAllowed(providerId: string): boolean {
  if (typeof providerId !== "string" || !PROVIDER_ID_PATTERN.test(providerId)) return false;
  return getModelEngineByokProviderIds().includes(providerId);
}

/**
 * Safe, human-readable label derived from the validated identifier only. It
 * never echoes arbitrary input and carries no branding or verification claim.
 */
function displayNameFor(providerId: string): string {
  return providerId
    .split(/[-_.]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/** Descriptors for the allowlisted providers. Never marks any as verified. */
export function getModelEngineByokProviders(): ProviderDescriptor[] {
  return getModelEngineByokProviderIds().map((providerId) => ({
    id: providerId,
    displayName: displayNameFor(providerId) || providerId,
    integrationState: "configured_unverified",
    supportedAccessModes: ["byok"],
  }));
}
