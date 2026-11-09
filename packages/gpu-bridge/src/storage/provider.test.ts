import test from "node:test";
import assert from "node:assert/strict";
import { createObjectStorageProvider } from "./provider.ts";
import { MockCloudObjectStorage } from "./contracts.ts";
import { S3CompatibleObjectStorage } from "./s3-compatible.ts";

test("defaults to the in-memory adapter only when no driver is configured", () => {
  assert.ok(createObjectStorageProvider({}) instanceof MockCloudObjectStorage);
});

test("rejects unknown storage drivers", () => {
  assert.throws(
    () => createObjectStorageProvider({ OBJECT_STORAGE_DRIVER: "filesystem" }),
    /object_storage_driver_unsupported/,
  );
});

test("S3 mode fails closed when required endpoint or credentials are missing", () => {
  assert.throws(
    () => createObjectStorageProvider({ OBJECT_STORAGE_DRIVER: "s3" }),
    /s3_endpoint_and_bucket_required/,
  );
  assert.throws(
    () => createObjectStorageProvider({
      OBJECT_STORAGE_DRIVER: "s3",
      S3_ENDPOINT: "https://objects.example.test",
      S3_BUCKET: "axyron-artifacts",
    }),
    /s3_credentials_required/,
  );
});

test("S3 mode constructs the real S3-compatible provider with explicit configuration", () => {
  const provider = createObjectStorageProvider({
    OBJECT_STORAGE_DRIVER: "s3",
    S3_ENDPOINT: "https://objects.example.test",
    S3_BUCKET: "axyron-artifacts",
    S3_REGION: "us-east-1",
    S3_ACCESS_KEY_ID: "test-access",
    S3_SECRET_ACCESS_KEY: "test-secret",
    S3_PREFIX: "atomic",
    S3_FORCE_PATH_STYLE: "true",
  });
  assert.ok(provider instanceof S3CompatibleObjectStorage);
});

test("requires an explicit durable storage driver in production", () => {
  assert.throws(
    () => createObjectStorageProvider({ NODE_ENV: "production" }),
    /object_storage_driver_required_in_production/,
  );
});

test("forbids ephemeral memory storage in production", () => {
  assert.throws(
    () => createObjectStorageProvider({ NODE_ENV: "production", OBJECT_STORAGE_DRIVER: "memory" }),
    /object_storage_memory_forbidden_in_production/,
  );
});
