import { createObjectStorageProvider, type ObjectStorageProvider } from "@axyron/gpu-bridge";
import { isProductionEnvironment } from "./env.ts";

let provider: ObjectStorageProvider | null = null;
let providerConfigKey: string | null = null;

function configKey(env: Record<string, string | undefined>) {
  return [
    env.NODE_ENV, env.APP_ENV, env.OBJECT_STORAGE_DRIVER,
    env.S3_ENDPOINT, env.S3_BUCKET, env.S3_REGION,
    env.S3_ACCESS_KEY_ID, env.S3_SECRET_ACCESS_KEY, env.S3_SESSION_TOKEN,
    env.S3_FORCE_PATH_STYLE, env.S3_PREFIX, env.S3_REQUEST_TIMEOUT_MS,
  ].join("\u0000");
}

export function getObjectStorageProvider(
  env: Record<string, string | undefined> = process.env,
): ObjectStorageProvider {
  const key = configKey(env);
  if (!provider || providerConfigKey !== key) {
    provider = createObjectStorageProvider(env);
    providerConfigKey = key;
  }
  return provider;
}

export function resetObjectStorageProviderForTests() {
  provider = null;
  providerConfigKey = null;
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
    // The provider applies S3_PREFIX itself; the readiness key must therefore
    // be relative to that prefix or it would probe a doubled path.
    const probeKey = ".axyron-readiness-probe";
    await storage.head(probeKey);
    return { ok: true };
  } catch (error) {
    const reason = error instanceof Error ? error.message.split(":")[0] : "object_storage_unavailable";
    return { ok: false, reason };
  }
}
