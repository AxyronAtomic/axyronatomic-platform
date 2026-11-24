import { createHash } from "node:crypto";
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

test("parses multiline S3 XML and decodes XML entities in multipart upload IDs", async () => {
  const store = new S3CompatibleObjectStorage(config);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(
    "<InitiateMultipartUploadResult>\n  <UploadId>upload&amp;part-1</UploadId>\n</InitiateMultipartUploadResult>",
    { status: 200 },
  );
  try {
    const result = await store.initMultipart("run-xml/model.bin");
    assert.equal(result.uploadId, "upload&part-1");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("requires explicit credentials", () => {
  assert.throws(
    () => new S3CompatibleObjectStorage({ endpoint: config.endpoint, bucket: config.bucket }),
    /s3_credentials_required/,
  );
});

test("rejects newline-bearing credentials and normalizes safe prefixes", () => {
  assert.throws(
    () => new S3CompatibleObjectStorage({ ...config, accessKeyId: "access" + String.fromCharCode(10) + "injected" }),
    /s3_credentials_invalid/,
  );
  const store = new S3CompatibleObjectStorage({ ...config, prefix: "///checkpoints///" });
  const originalFetch = globalThis.fetch;
  let capturedUrl = "";
  globalThis.fetch = async input => {
    capturedUrl = String(input);
    return new Response("", { status: 200 });
  };
  return store.put({ key: "run-1/model.bin", bytes: new Uint8Array([1]) }).then(() => {
    assert.match(capturedUrl, /axyron-artifacts\/checkpoints\/run-1\/model\.bin$/);
  }).finally(() => { globalThis.fetch = originalFetch; });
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
    () => new S3CompatibleObjectStorage({ ...config, sessionToken: "bad\nheader" }),
    /s3_credentials_invalid/,
  );
});


test("computes completed multipart size and checksum when HEAD metadata is absent", async () => {
  const store = new S3CompatibleObjectStorage(config);
  const originalFetch = globalThis.fetch;
  const objectBytes = new TextEncoder().encode("multipart-object");
  const partChecksum = createHash("sha256").update(objectBytes).digest("base64");
  let calls = 0;
  globalThis.fetch = async (_input, init) => {
    calls += 1;
    if (init?.method === "GET" && calls === 1) {
      return new Response(
        `<ListPartsResult><Part><PartNumber>1</PartNumber><ETag>"etag-1"</ETag><ChecksumSHA256>${partChecksum}</ChecksumSHA256></Part></ListPartsResult>`,
        { status: 200 },
      );
    }
    if (init?.method === "POST") return new Response("<CompleteMultipartUploadResult/>", { status: 200 });
    if (init?.method === "HEAD") return new Response(null, { status: 200, headers: { "content-length": "0" } });
    if (init?.method === "GET") return new Response(objectBytes, { status: 200 });
    if (init?.method === "PUT") return new Response("", { status: 200 });
    throw new Error("unexpected_s3_request");
  };
  try {
    const result = await store.completeMultipart({
      uploadId: "upload-2",
      key: "run-2/model.bin",
      parts: [{ partNumber: 1, sha256: createHash("sha256").update(objectBytes).digest("hex") }],
    });
    assert.equal(result.bytes, objectBytes.byteLength);
    assert.equal(result.sha256, createHash("sha256").update(objectBytes).digest("hex"));
    assert.equal(calls, 5);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("rejects stale multipart SHA-256 metadata after reading the committed object", async () => {
  const store = new S3CompatibleObjectStorage(config);
  const originalFetch = globalThis.fetch;
  const objectBytes = new TextEncoder().encode("actual-multipart-object");
  const actualHash = createHash("sha256").update(objectBytes).digest("hex");
  const partChecksum = createHash("sha256").update(objectBytes).digest("base64");
  let calls = 0;
  globalThis.fetch = async (_input, init) => {
    calls += 1;
    if (init?.method === "GET" && calls === 1) {
      return new Response(
        `<ListPartsResult><Part><PartNumber>1</PartNumber><ETag>"etag-1"</ETag><ChecksumSHA256>${partChecksum}</ChecksumSHA256></Part></ListPartsResult>`,
        { status: 200 },
      );
    }
    if (init?.method === "POST") return new Response("<CompleteMultipartUploadResult/>", { status: 200 });
    if (init?.method === "HEAD") {
      return new Response(null, { status: 200, headers: { "content-length": String(objectBytes.byteLength), "x-amz-meta-sha256": "0".repeat(64) } });
    }
    if (init?.method === "GET") return new Response(objectBytes, { status: 200 });
    throw new Error("unexpected_s3_request");
  };
  try {
    await assert.rejects(
      store.completeMultipart({
        uploadId: "upload-stale-metadata",
        key: "run-stale/model.bin",
        parts: [{ partNumber: 1, sha256: actualHash }],
      }),
      /s3_completed_object_metadata_hash_mismatch/,
    );
    assert.equal(calls, 4);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("rejects malformed remote multipart part numbers", async () => {
  const store = new S3CompatibleObjectStorage(config);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(
    `<ListPartsResult><Part><ETag>"etag-1"</ETag><ChecksumSHA256>AAAA</ChecksumSHA256></Part></ListPartsResult>`,
    { status: 200 },
  );
  try {
    await assert.rejects(
      store.completeMultipart({
        uploadId: "upload-invalid",
        key: "run-invalid/model.bin",
        parts: [{ partNumber: 1, sha256: "0".repeat(64) }],
      }),
      /s3_multipart_remote_part_number_invalid/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("paginates S3 ListParts before completing large multipart uploads", async () => {
  const store = new S3CompatibleObjectStorage(config);
  const originalFetch = globalThis.fetch;
  const first = new TextEncoder().encode("part-one");
  const second = new TextEncoder().encode("part-two");
  const combined = new Uint8Array([...first, ...second]);
  const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const checksum = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("base64");
  let calls = 0;
  let secondPageUrl = "";
  globalThis.fetch = async (input, init) => {
    calls += 1;
    if (init?.method === "GET" && calls === 1) {
      return new Response(
        "<ListPartsResult><Part><PartNumber>1</PartNumber><ETag>\"etag-1\"</ETag><ChecksumSHA256>" + checksum(first) + "</ChecksumSHA256></Part><IsTruncated>true</IsTruncated><NextPartNumberMarker>1</NextPartNumberMarker></ListPartsResult>",
        { status: 200 },
      );
    }
    if (init?.method === "GET" && calls === 2) {
      secondPageUrl = String(input);
      return new Response(
        "<ListPartsResult><Part><PartNumber>2</PartNumber><ETag>\"etag-2\"</ETag><ChecksumSHA256>" + checksum(second) + "</ChecksumSHA256></Part><IsTruncated>false</IsTruncated></ListPartsResult>",
        { status: 200 },
      );
    }
    if (init?.method === "POST") return new Response("<CompleteMultipartUploadResult/>", { status: 200 });
    if (init?.method === "HEAD") return new Response(null, { status: 200, headers: { "content-length": String(combined.byteLength) } });
    if (init?.method === "GET") return new Response(combined, { status: 200 });
    if (init?.method === "PUT") return new Response("", { status: 200 });
    throw new Error("unexpected_s3_request");
  };
  try {
    const result = await store.completeMultipart({
      uploadId: "upload-paged",
      key: "run-paged/model.bin",
      parts: [{ partNumber: 1, sha256: hash(first) }, { partNumber: 2, sha256: hash(second) }],
    });
    assert.equal(result.bytes, combined.byteLength);
    assert.equal(result.sha256, hash(combined));
    assert.match(secondPageUrl, /part-number-marker=1/);
    assert.equal(calls, 6);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("treats an S3 HTTP 200 XML Error as a failed multipart completion", async () => {
  const store = new S3CompatibleObjectStorage(config);
  const originalFetch = globalThis.fetch;
  const part = new TextEncoder().encode("part-data");
  const checksum = createHash("sha256").update(part).digest("base64");
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) {
      return new Response(
        `<ListPartsResult><Part><PartNumber>1</PartNumber><ETag>\"etag-1\"</ETag><ChecksumSHA256>${checksum}</ChecksumSHA256></Part></ListPartsResult>`,
        { status: 200 },
      );
    }
    return new Response("<Error><Code>InternalError</Code><Message>completion failed</Message></Error>", { status: 200 });
  };
  try {
    await assert.rejects(
      store.completeMultipart({
        uploadId: "upload-1",
        key: "run-1/model.bin",
        parts: [{ partNumber: 1, sha256: createHash("sha256").update(part).digest("hex") }],
      }),
      /s3_multipart_completion_error:InternalError/,
    );
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
