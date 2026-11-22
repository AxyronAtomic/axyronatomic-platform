import test from "node:test";
import assert from "node:assert/strict";
import {
  getObjectStorageProvider,
  resetObjectStorageProviderForTests,
  checkObjectStorageReadiness,
} from "./object-storage.ts";

test.afterEach(() => resetObjectStorageProviderForTests());

test("production readiness does not perform network I/O outside production", async () => {
  assert.deepEqual(await checkObjectStorageReadiness({ APP_ENV: "test" }), { ok: true });
});

test("production provider is cached between readiness checks", () => {
  const env = {
    APP_ENV: "production",
    OBJECT_STORAGE_DRIVER: "s3",
    S3_ENDPOINT: "https://objects.example.com",
    S3_BUCKET: "axyron-artifacts",
    S3_REGION: "us-east-1",
    S3_ACCESS_KEY_ID: "test-access",
    S3_SECRET_ACCESS_KEY: "test-secret",
    S3_FORCE_PATH_STYLE: "true",
  };
  const first = getObjectStorageProvider(env);
  const second = getObjectStorageProvider(env);
  assert.strictEqual(first, second);
});

test("production readiness reports configuration failures without leaking secrets", async () => {
  const env = {
    APP_ENV: "production",
    OBJECT_STORAGE_DRIVER: "s3",
    S3_ENDPOINT: "https://objects.example.com/?secret=do-not-log",
    S3_BUCKET: "axyron-artifacts",
    S3_REGION: "us-east-1",
    S3_ACCESS_KEY_ID: "secret-access-id",
    S3_SECRET_ACCESS_KEY: "super-secret-value",
    S3_FORCE_PATH_STYLE: "true",
  };
  const result = await checkObjectStorageReadiness(env);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(!result.reason.includes("secret-access-id"));
    assert.ok(!result.reason.includes("super-secret-value"));
    assert.ok(!result.reason.includes("do-not-log"));
  }
});

test("provider cache is isolated when runtime storage configuration changes", () => {
  const base = {
    APP_ENV: "production",
    OBJECT_STORAGE_DRIVER: "s3",
    S3_ENDPOINT: "https://objects.example.com",
    S3_BUCKET: "axyron-artifacts",
    S3_REGION: "us-east-1",
    S3_ACCESS_KEY_ID: "access-a",
    S3_SECRET_ACCESS_KEY: "secret-a",
    S3_FORCE_PATH_STYLE: "true",
  };
  const first = getObjectStorageProvider(base);
  const second = getObjectStorageProvider({ ...base, S3_BUCKET: "axyron-artifacts-b" });
  assert.notStrictEqual(first, second);
});
