import type { ObjectStore } from "./objects.ts";
import { InMemoryObjectStore } from "./objects.ts";
import { LocalFsObjectStore } from "./persistent.ts";
import { S3CompatibleObjectStorage, type S3CompatibleConfig } from "./s3-compatible.ts";

export type ObjectStoreConfig =
  | { driver: "memory" }
  | { driver: "local"; rootDir: string }
  | { driver: "s3"; s3: S3CompatibleConfig };

/**
 * Explicit object-store selection. Credentials/configuration are injected by the caller;
 * this factory never reads environment files or silently falls back from S3 to local disk.
 */
export function createObjectStore(config: ObjectStoreConfig): ObjectStore {
  switch (config.driver) {
    case "memory":
      return new InMemoryObjectStore();
    case "local":
      if (!config.rootDir.trim()) throw new Error("object_store_root_required");
      return new LocalFsObjectStore(config.rootDir);
    case "s3":
      return new S3CompatibleObjectStorage(config.s3);
    default: {
      const exhaustive: never = config;
      throw new Error(`object_store_driver_unsupported:${String(exhaustive)}`);
    }
  }
}
