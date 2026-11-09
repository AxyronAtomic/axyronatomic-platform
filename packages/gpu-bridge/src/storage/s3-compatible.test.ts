import test from "node:test";
import assert from "node:assert/strict";
import { S3CompatibleObjectStorage } from "./s3-compatible.ts";

const config = {
  endpoint: "https://objects.example.test",
  bucket: "axyron-artifacts",
  region: "us-east-1",
  accessKeyId: "test-access",
  secretAccessKey: "test-secret",
  prefix: "checkpoints",
};

test("requires explicit credentials", () => {
  assert.throws(
    () => new S3CompatibleObjectStorage({ endpoint: config.endpoint, bucket: config.bucket }),
    /s3_credentials_required/,
  );
});

test("rejects non-TLS remote endpoints", () => {
  assert.throws(
    () => new S3CompatibleObjectStorage({ ...config, endpoint: "http://objects.example.test" }),
    /s3_https_required/,
  );
});

test("rejects unsafe object keys before network access", async () => {
  const store = new S3CompatibleObjectStorage(config);
  await assert.rejects(
    () => store.put({ key: "../secrets", bytes: new Uint8Array([1]) }),
    /invalid_object_key/,
  );
});

test("PUT signs the request and stores a SHA-256 metadata value", async () => {
  const store = new S3CompatibleObjectStorage(config);
  const originalFetch = globalThis.fetch;
  let capturedUrl = "";
  let capturedHeaders: Headers | undefined;
  let capturedBody = new Uint8Array();
  globalThis.fetch = async (input, init) => {
    capturedUrl = String(input);
    capturedHeaders = new Headers(init?.headers);
    capturedBody = new Uint8Array(init?.body as ArrayBuffer);
    return new Response("", { status: 200 });
  };
  try {
    const bytes = new TextEncoder().encode("atomic-checkpoint");
    const result = await store.put({ key: "run-1/model.bin", bytes });
    assert.equal(result.key, "run-1/model.bin");
    assert.equal(result.bytes, bytes.byteLength);
    assert.match(capturedUrl, /axyron-artifacts\/checkpoints\/run-1\/model\.bin$/);
    assert.match(capturedHeaders?.get("authorization") || "", /^AWS4-HMAC-SHA256 Credential=test-access\//);
    assert.ok(capturedHeaders?.get("x-amz-date"));
    assert.equal(capturedHeaders?.get("x-amz-content-sha256")?.length, 64);
    assert.equal(capturedHeaders?.get("x-amz-meta-sha256"), result.sha256);
    assert.deepEqual(capturedBody, bytes);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("rejects a caller-provided checksum mismatch without sending a request", async () => {
  const store = new S3CompatibleObjectStorage(config);
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response("", { status: 200 });
  };
  try {
    await assert.rejects(
      () => store.put({ key: "run-1/model.bin", bytes: new Uint8Array([1, 2]), sha256: "0".repeat(64) }),
      /object_sha_mismatch/,
    );
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
