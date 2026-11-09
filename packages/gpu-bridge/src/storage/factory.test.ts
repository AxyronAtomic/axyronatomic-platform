import test from "node:test";
import assert from "node:assert/strict";
import { createObjectStore } from "./factory.ts";

test("creates an isolated in-memory object store", async () => {
  const store = createObjectStore({ driver: "memory" });
  const bytes = new TextEncoder().encode("atomic");
  const saved = await store.put({ key: "models/checkpoint.bin", bytes });
  assert.equal(saved.bytes, bytes.byteLength);
  assert.deepEqual(await store.get("models/checkpoint.bin"), bytes);
});

test("requires a local root directory", () => {
  assert.throws(() => createObjectStore({ driver: "local", rootDir: " " }), /object_store_root_required/);
});

test("requires explicit S3 credentials and never silently falls back", () => {
  assert.throws(
    () => createObjectStore({ driver: "s3", s3: { endpoint: "https://objects.example.test", bucket: "axyron-artifacts" } }),
    /s3_credentials_required/,
  );
});
