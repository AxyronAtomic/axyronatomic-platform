import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { verifyModelArtifact, verifySignedModelManifest } from "./src/artifact-verifier.mjs";

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  return "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";
}

function fingerprint(publicKey) {
  return createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("hex");
}

function makeManifest(privateKey, bytes, overrides = {}) {
  const now = new Date("2026-12-05T12:00:00.000Z");
  const fields = {
    schemaVersion: 1,
    modelId: "axyron-test-model",
    modelVersion: "1.0.0",
    sha256: createHash("sha256").update(bytes).digest("hex"),
    sizeBytes: bytes.length,
    fileName: "model.gguf",
    runtime: "llama.cpp",
    licenseId: "commercial-approved-v1",
    licenseStatus: "approved",
    issuedAt: "2026-12-05T11:00:00.000Z",
    expiresAt: "2026-12-06T11:00:00.000Z",
    ...overrides,
  };
  const signature = sign(null, Buffer.from("AXYRON-COMPUTE-MODEL-MANIFEST-V1\n" + canonicalJson(fields)), privateKey).toString("base64");
  return { now, json: canonicalJson({ ...fields, signature }) };
}

test("verifies a signed manifest and exact artifact bytes", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const bytes = Buffer.from("verified-model-artifact");
  const { now, json } = makeManifest(privateKey, bytes);
  const root = await mkdtemp(path.join(os.tmpdir(), "axyron-model-"));
  try {
    await writeFile(path.join(root, "model.gguf"), bytes, { mode: 0o600 });
    const result = await verifyModelArtifact(json, {
      modelRoot: root,
      trustedRegistryPublicKey: publicKey.export({ type: "spki", format: "pem" }),
      trustedRegistryKeyFingerprintSha256: fingerprint(publicKey),
      now,
    });
    assert.equal(result.verified, true);
    assert.equal(result.launchAllowed, false);
    assert.equal(result.status, "artifact_verified_not_executable");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects an artifact whose bytes differ from the signed digest", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const { now, json } = makeManifest(privateKey, Buffer.from("expected"));
  const root = await mkdtemp(path.join(os.tmpdir(), "axyron-model-"));
  try {
    await writeFile(path.join(root, "model.gguf"), "tampered", { mode: 0o600 });
    const result = await verifyModelArtifact(json, {
      modelRoot: root,
      trustedRegistryPublicKey: publicKey.export({ type: "spki", format: "pem" }),
      trustedRegistryKeyFingerprintSha256: fingerprint(publicKey),
      now,
    });
    assert.equal(result.verified, false);
    assert.equal(result.reason, "model_artifact_digest_mismatch");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects path traversal even when the manifest is correctly signed", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const { now, json } = makeManifest(privateKey, Buffer.from("x"), { fileName: "../outside.gguf" });
  const result = verifySignedModelManifest(json, {
    trustedRegistryPublicKey: publicKey.export({ type: "spki", format: "pem" }),
    trustedRegistryKeyFingerprintSha256: fingerprint(publicKey),
    now,
  });
  assert.equal(result.verified, false);
  assert.equal(result.reason, "model_filename_invalid");
});

test("rejects expired signed manifests", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const { json } = makeManifest(privateKey, Buffer.from("x"), {
    expiresAt: "2026-12-05T11:59:00.000Z",
  });
  const result = verifySignedModelManifest(json, {
    trustedRegistryPublicKey: publicKey.export({ type: "spki", format: "pem" }),
    trustedRegistryKeyFingerprintSha256: fingerprint(publicKey),
    now: new Date("2026-12-05T12:00:00.000Z"),
  });
  assert.equal(result.verified, false);
  assert.equal(result.reason, "manifest_expired");
});


test("requires an independently pinned registry key fingerprint", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const { now, json } = makeManifest(privateKey, Buffer.from("x"));
  const result = verifySignedModelManifest(json, {
    trustedRegistryPublicKey: publicKey.export({ type: "spki", format: "pem" }),
    now,
  });
  assert.equal(result.verified, false);
  assert.equal(result.reason, "trusted_registry_key_fingerprint_missing_or_invalid");
});

test("rejects a registry key whose fingerprint differs from the independent pin", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const { publicKey: otherKey } = generateKeyPairSync("ed25519");
  const { now, json } = makeManifest(privateKey, Buffer.from("x"));
  const result = verifySignedModelManifest(json, {
    trustedRegistryPublicKey: publicKey.export({ type: "spki", format: "pem" }),
    trustedRegistryKeyFingerprintSha256: fingerprint(otherKey),
    now,
  });
  assert.equal(result.verified, false);
  assert.equal(result.reason, "registry_key_fingerprint_mismatch");
});


test("rejects duplicate JSON keys and non-canonical manifest encodings", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const { now, json } = makeManifest(privateKey, Buffer.from("x"));
  const duplicateKeyJson = json.replace('"schemaVersion":1,', '"schemaVersion":1,"schemaVersion":1,');
  const result = verifySignedModelManifest(duplicateKeyJson, {
    trustedRegistryPublicKey: publicKey.export({ type: "spki", format: "pem" }),
    trustedRegistryKeyFingerprintSha256: fingerprint(publicKey),
    now,
  });
  assert.equal(result.verified, false);
  assert.equal(result.reason, "manifest_json_not_canonical");

  const whitespaceJson = " " + json;
  const whitespaceResult = verifySignedModelManifest(whitespaceJson, {
    trustedRegistryPublicKey: publicKey.export({ type: "spki", format: "pem" }),
    trustedRegistryKeyFingerprintSha256: fingerprint(publicKey),
    now,
  });
  assert.equal(whitespaceResult.verified, false);
  assert.equal(whitespaceResult.reason, "manifest_json_not_canonical");
});
