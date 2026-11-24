import type { ObjectStorageProvider } from "./contracts.ts";
import { MockCloudObjectStorage } from "./contracts.ts";
import { S3CompatibleObjectStorage, type S3CompatibleConfig } from "./s3-compatible.ts";

export type ObjectStorageEnvironment = Record<string, string | undefined>;

/**
 * Resolve the storage backend explicitly from runtime configuration.
 * Production S3 mode fails closed when required settings are missing;
 * it never silently falls back to process memory.
 */
export function createObjectStorageProvider(
  env: ObjectStorageEnvironment = process.env,
): ObjectStorageProvider {
  const configuredDriver = env.OBJECT_STORAGE_DRIVER?.trim();
  const production = env.NODE_ENV === "production" || env.APP_ENV === "production";
  if (!configuredDriver && production) {
    throw new Error("object_storage_driver_required_in_production");
  }
  const driver = String(configuredDriver || "memory").toLowerCase();

  if (driver === "memory") {
    if (production) throw new Error("object_storage_memory_forbidden_in_production");
    return new MockCloudObjectStorage();
  }
  if (driver !== "s3") throw new Error("object_storage_driver_unsupported");

  const config: S3CompatibleConfig = {
    endpoint: String(env.S3_ENDPOINT || ""),
    bucket: String(env.S3_BUCKET || ""),
    region: env.S3_REGION || "us-east-1",
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    sessionToken: env.S3_SESSION_TOKEN,
    forcePathStyle: env.S3_FORCE_PATH_STYLE === undefined
      ? true
      : env.S3_FORCE_PATH_STYLE.toLowerCase() === "true",
    prefix: env.S3_PREFIX || "",
    requestTimeoutMs: env.S3_REQUEST_TIMEOUT_MS === undefined
      ? 30_000
      : Number(env.S3_REQUEST_TIMEOUT_MS),
  };

  return new S3CompatibleObjectStorage(config);
}
