import { createObjectStorageProvider, type ObjectStorageProvider } from "@axyron/gpu-bridge";
import { isProductionEnvironment } from "./env.ts";

let provider: ObjectStorageProvider | null = null;

export function getObjectStorageProvider(
  env: Record<string, string | undefined> = process.env,
): ObjectStorageProvider {
  if (!provider) provider = createObjectStorageProvider(env);
  return provider;
}

export function resetObjectStorageProviderForTests() {
  provider = null;
}

/**
 * Validate the configured production bucket without writing data.
 * HEAD against a deterministic, non-existent probe key verifies DNS/TLS,
 * bucket routing and credentials while remaining read-only.
 */
export async function checkObjectStorageReadiness(
  env: Record<string, string | undefined> = process.env,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!isProductionEnvironment(env)) return { ok: true };
  try {
    const storage = getObjectStorageProvider(env);
    const probeKey = `${env.S3_PREFIX || ""}.axyron-readiness-probe`;
    await storage.head(probeKey);
    return { ok: true };
  } catch (error) {
    const reason = error instanceof Error ? error.message.split(":")[0] : "object_storage_unavailable";
    return { ok: false, reason };
  }
}
