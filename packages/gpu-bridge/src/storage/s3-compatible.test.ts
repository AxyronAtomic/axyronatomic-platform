import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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

test("rejects endpoint credentials, query strings and fragments", () => {
  for (const endpoint of [
    "https://user:secret@objects.example.test",
    "https://objects.example.test?tenant=other",
    "https://objects.example.test#fragment",
  ]) {
    assert.throws(
      () => new S3CompatibleObjectStorage({ ...config, endpoint }),
      /s3_endpoint_must_not_contain_credentials_query_or_fragment/,
    );
  }
});

test("rejects unsafe object key segments and control characters", async () => {
  const store = new S3CompatibleObjectStorage(config);
  for (const key of ["../secret", "folder/./secret", "folder//secret", "folder\\\\secret", "bad\\nkey"]) {
    await assert.rejects(
      () => store.put({ key, bytes: new Uint8Array([1]) }),
      /invalid_object_key/,
    );
  }
});

test("rejects invalid bucket names and timeout values", () => {
  assert.throws(
    () => new S3CompatibleObjectStorage({ ...config, bucket: "Bad_Bucket" }),
    /s3_bucket_name_invalid/,
  );
  assert.throws(
    () => new S3CompatibleObjectStorage({ ...config, requestTimeoutMs: 1 }),
    /s3_request_timeout_invalid/,
  );
});

test("rejects traversal in configured object prefix and malformed signing settings", () => {
  assert.throws(
    () => new S3CompatibleObjectStorage({ ...config, prefix: "checkpoints/../private" }),
    /s3_prefix_invalid/,
  );
  assert.throws(
    () => new S3CompatibleObjectStorage({ ...config, region: "bad region" }),
    /s3_region_invalid/,
  );
  assert.throws(
    () => new S3CompatibleObjectStorage({ ...config, sessionToken: "bad\\nheader" }),
    /s3_credentials_invalid/,
  );
});

test("completes multipart uploads only after verifying remote part checksums", async () => {
  const store = new S3CompatibleObjectStorage(config);
  const originalFetch = globalThis.fetch;
  const bytes = new TextEncoder().encode("part1");
  const digest = createHash("sha256").update(bytes).digest("hex");
  const checksum = Buffer.from(digest, "hex").toString("base64");
  const calls: string[] = [];
  globalThis.fetch = async (_input, init) => {
    const method = String(init?.method || "GET");
    calls.push(method);
    if (method === "GET") {
      return new Response(
        `<ListPartsResult><Part><PartNumber>1</PartNumber><ETag>"etag-1"</ETag><ChecksumSHA256>${checksum}</ChecksumSHA256></Part></ListPartsResult>`,
        { status: 200 },
      );
    }
    if (method === "HEAD") {
      return new Response(null, { status: 200, headers: { "content-length": String(bytes.byteLength), "x-amz-meta-sha256": digest } });
    }
    return new Response("", { status: 200 });
  };
  try {
    const result = await store.completeMultipart({
      uploadId: "upload-1",
      key: "run-1/model.bin",
      parts: [{ partNumber: 1, sha256: digest }],
    });
    assert.equal(result.sha256, digest);
    assert.equal(result.bytes, bytes.byteLength);
    assert.equal(result.manifestKey, "run-1/model.bin.manifest.json");
    assert.deepEqual(calls, ["GET", "POST", "HEAD", "PUT"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("returns null for missing S3 objects", async () => {
  const store = new S3CompatibleObjectStorage(config);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("missing", { status: 404 });
  try {
    assert.equal(await store.get("missing.bin"), null);
    assert.equal(await store.head("missing.bin"), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
