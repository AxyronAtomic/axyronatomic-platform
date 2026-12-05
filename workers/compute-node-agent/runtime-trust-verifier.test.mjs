import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, chmod, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createHash,
  generateKeyPairSync,
  sign,
} from "node:crypto";
import {
  verifySignedRuntimeManifest,
  verifyTrustedRuntimeBinary,
} from "./src/runtime-trust-verifier.mjs";

const CONTEXT = "AXYRON-COMPUTE-RUNTIME-MANIFEST-V1\n";
const canonicalJson = (value) => value === null || typeof value !== "object"
  ? JSON.stringify(value)
  : Array.isArray(value)
    ? "[" + value.map(canonicalJson).join(",") + "]"
    : "{" + Object.keys(value).sort().map((key) =>
      JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";

function setupManifest(bytes = Buffer.from("#!/bin/sh\nexit 0\n")) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const publicPem = publicKey.export({ type: "spki", format: "pem" });
  const fingerprint = createHash("sha256")
    .update(publicKey.export({ type: "spki", format: "der" })).digest("hex");
  const now = new Date();
  const fields = {
    schemaVersion: 1,
    runtime: "llama.cpp",
    runtimeVersion: "1.2.3",
    sha256: createHash("sha256").update(bytes).digest("hex"),
    sizeBytes: bytes.length,
    issuedAt: new Date(now.getTime() - 60_000).toISOString(),
    expiresAt: new Date(now.getTime() + 24 * 60 * 60_000).toISOString(),
  };
  const signature = sign(null, Buffer.from(CONTEXT + canonicalJson(fields)), privateKey).toString("base64");
  return {
    bytes,
    manifestJson: canonicalJson({ ...fields, signature }),
    publicPem,
    fingerprint,
  };
}

test("accepts a canonical Ed25519-signed runtime manifest with an independent key pin", () => {
  const fixture = setupManifest();
  const result = verifySignedRuntimeManifest(fixture.manifestJson, {
    trustedRegistryPublicKey: fixture.publicPem,
    trustedRegistryKeyFingerprintSha256: fixture.fingerprint,
  });
  assert.equal(result.verified, true);
  assert.equal(result.launchAllowed, false);
  assert.equal(result.manifest.runtime, "llama.cpp");
});

test("rejects a runtime manifest when the independent fingerprint does not match", () => {
  const fixture = setupManifest();
  const result = verifySignedRuntimeManifest(fixture.manifestJson, {
    trustedRegistryPublicKey: fixture.publicPem,
    trustedRegistryKeyFingerprintSha256: "0".repeat(64),
  });
  assert.equal(result.verified, false);
  assert.equal(result.reason, "runtime_registry_key_fingerprint_mismatch");
});

test("rejects alternate JSON encodings even when parsed fields look identical", () => {
  const fixture = setupManifest();
  const result = verifySignedRuntimeManifest(" " + fixture.manifestJson, {
    trustedRegistryPublicKey: fixture.publicPem,
    trustedRegistryKeyFingerprintSha256: fixture.fingerprint,
  });
  assert.equal(result.verified, false);
  assert.equal(result.reason, "runtime_manifest_not_canonical_or_schema_invalid");
});

test("rejects a manifest whose signed runtime metadata has been altered", () => {
  const fixture = setupManifest();
  const parsed = JSON.parse(fixture.manifestJson);
  parsed.runtimeVersion = "9.9.9";
  const result = verifySignedRuntimeManifest(canonicalJson(parsed), {
    trustedRegistryPublicKey: fixture.publicPem,
    trustedRegistryKeyFingerprintSha256: fixture.fingerprint,
  });
  assert.equal(result.verified, false);
  assert.equal(result.reason, "runtime_manifest_signature_invalid");
});

test("verifies signed metadata and local executable bytes without authorizing execution", {
  skip: process.platform === "win32",
}, async (t) => {
  const fixture = setupManifest();
  const root = await mkdtemp(path.join(os.tmpdir(), "axyron-trusted-runtime-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const executablePath = path.join(root, "runtime");
  await writeFile(executablePath, fixture.bytes, { mode: 0o700 });
  await chmod(executablePath, 0o700);

  const result = await verifyTrustedRuntimeBinary(fixture.manifestJson, {
    executablePath,
    trustedRegistryPublicKey: fixture.publicPem,
    trustedRegistryKeyFingerprintSha256: fixture.fingerprint,
  });
  assert.equal(result.verified, true);
  assert.equal(result.launchAllowed, false);
  assert.equal(result.status, "trusted_runtime_binary_verified_not_executable");
});

test("does not accept a remote executable path because the path is local configuration", async () => {
  const fixture = setupManifest();
  const result = await verifyTrustedRuntimeBinary(fixture.manifestJson, {
    trustedRegistryPublicKey: fixture.publicPem,
    trustedRegistryKeyFingerprintSha256: fixture.fingerprint,
  });
  assert.equal(result.verified, false);
  assert.equal(result.reason, "local_runtime_path_missing_or_not_absolute");
});
