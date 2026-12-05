import path from "node:path";
import {
  createHash,
  createPublicKey,
  timingSafeEqual,
  verify as verifySignature,
} from "node:crypto";
import { verifyLocalRuntimeBinary } from "./runtime-binary-verifier.mjs";
import { loadRuntimeTrustAnchor } from "./runtime-trust-store.mjs";

const MAX_MANIFEST_BYTES = 8 * 1024;
const SIGNING_CONTEXT = "AXYRON-COMPUTE-RUNTIME-MANIFEST-V1\n";
const MAX_RUNTIME_BYTES = 512 * 1024 * 1024;
const RUNTIMES = new Set(["llama.cpp", "vllm"]);
const SHA256_PATTERN = /^[a-f0-9]{64}$/i;
const VERSION_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}$/;
const FIELDS = [
  "schemaVersion", "runtime", "runtimeVersion", "sha256",
  "sizeBytes", "issuedAt", "expiresAt", "signature",
];

function reject(reason) {
  return { verified: false, launchAllowed: false, status: "rejected", reason };
}

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  return "{" + Object.keys(value).sort().map((key) =>
    JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";
}

function exactKeys(value, expected) {
  const keys = Object.keys(value);
  return keys.length === expected.length && keys.every((key) => expected.includes(key));
}

function timestamp(value) {
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return null;
  try {
    return new Date(parsed).toISOString() === value ? parsed : null;
  } catch {
    return null;
  }
}

export function verifySignedRuntimeManifest(manifestJson, {
  trustedRegistryPublicKey,
  trustedRegistryKeyFingerprintSha256,
  now = new Date(),
} = {}) {
  if (typeof manifestJson !== "string" || Buffer.byteLength(manifestJson, "utf8") > MAX_MANIFEST_BYTES) {
    return reject("runtime_manifest_missing_or_too_large");
  }
  if (typeof trustedRegistryPublicKey !== "string" || !trustedRegistryPublicKey.trim()) {
    return reject("trusted_runtime_registry_key_missing");
  }
  if (typeof trustedRegistryKeyFingerprintSha256 !== "string"
    || !SHA256_PATTERN.test(trustedRegistryKeyFingerprintSha256)) {
    return reject("trusted_runtime_registry_fingerprint_missing_or_invalid");
  }

  let manifest;
  try {
    manifest = JSON.parse(manifestJson);
  } catch {
    return reject("runtime_manifest_json_invalid");
  }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)
    || canonicalJson(manifest) !== manifestJson
    || !exactKeys(manifest, FIELDS)) {
    return reject("runtime_manifest_not_canonical_or_schema_invalid");
  }
  if (manifest.schemaVersion !== 1 || !RUNTIMES.has(manifest.runtime)) {
    return reject("runtime_manifest_version_or_runtime_invalid");
  }
  if (typeof manifest.runtimeVersion !== "string" || !VERSION_PATTERN.test(manifest.runtimeVersion)) {
    return reject("runtime_version_invalid");
  }
  if (typeof manifest.sha256 !== "string" || !SHA256_PATTERN.test(manifest.sha256)) {
    return reject("runtime_digest_invalid");
  }
  if (!Number.isSafeInteger(manifest.sizeBytes) || manifest.sizeBytes < 1 || manifest.sizeBytes > MAX_RUNTIME_BYTES) {
    return reject("runtime_size_out_of_policy");
  }

  const issuedAt = timestamp(manifest.issuedAt);
  const expiresAt = timestamp(manifest.expiresAt);
  const current = now instanceof Date ? now.getTime() : NaN;
  if (issuedAt === null || expiresAt === null || !Number.isFinite(current)
    || issuedAt > current + 30_000 || expiresAt <= current
    || expiresAt <= issuedAt || expiresAt - issuedAt > 30 * 24 * 60 * 60 * 1000) {
    return reject("runtime_manifest_time_invalid");
  }
  if (typeof manifest.signature !== "string"
    || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(manifest.signature)) {
    return reject("runtime_manifest_signature_encoding_invalid");
  }
  const signature = Buffer.from(manifest.signature, "base64");
  if (signature.length !== 64 || signature.toString("base64") !== manifest.signature) {
    return reject("runtime_manifest_signature_encoding_invalid");
  }

  const { signature: ignored, ...signedFields } = manifest;
  try {
    const publicKey = createPublicKey(trustedRegistryPublicKey);
    if (publicKey.asymmetricKeyType !== "ed25519") return reject("runtime_registry_key_must_be_ed25519");
    const actualFingerprint = createHash("sha256")
      .update(publicKey.export({ type: "spki", format: "der" })).digest();
    const expectedFingerprint = Buffer.from(trustedRegistryKeyFingerprintSha256, "hex");
    if (expectedFingerprint.length !== actualFingerprint.length
      || !timingSafeEqual(actualFingerprint, expectedFingerprint)) {
      return reject("runtime_registry_key_fingerprint_mismatch");
    }
    const valid = verifySignature(
      null,
      Buffer.from(SIGNING_CONTEXT + canonicalJson(signedFields), "utf8"),
      publicKey,
      signature,
    );
    if (!valid) return reject("runtime_manifest_signature_invalid");
  } catch {
    return reject("runtime_registry_public_key_invalid");
  }

  return {
    verified: true,
    launchAllowed: false,
    status: "runtime_manifest_verified",
    manifest: Object.freeze({
      runtime: manifest.runtime,
      runtimeVersion: manifest.runtimeVersion,
      sha256: manifest.sha256.toLowerCase(),
      sizeBytes: manifest.sizeBytes,
      issuedAt: manifest.issuedAt,
      expiresAt: manifest.expiresAt,
    }),
    reason: "Signed runtime metadata verified against an independently pinned Ed25519 key; binary bytes remain unverified.",
  };
}

/**
 * Verifies a signed runtime release and the local executable bytes.
 * executablePath is local configuration only; it is never read from a job or manifest.
 * The returned result is diagnostic and never authorizes process execution.
 */
export async function verifyTrustedRuntimeBinary(manifestJson, {
  executablePath,
  expectedUid,
  trustedRegistryPublicKey,
  trustedRegistryKeyFingerprintSha256,
  now = new Date(),
} = {}) {
  if (typeof executablePath !== "string" || !path.isAbsolute(executablePath)) {
    return reject("local_runtime_path_missing_or_not_absolute");
  }
  const signed = verifySignedRuntimeManifest(manifestJson, {
    trustedRegistryPublicKey,
    trustedRegistryKeyFingerprintSha256,
    now,
  });
  if (!signed.verified) return signed;

  const local = await verifyLocalRuntimeBinary({
    runtime: signed.manifest.runtime,
    executablePath,
    sha256: signed.manifest.sha256,
    maxBytes: signed.manifest.sizeBytes,
    ...(expectedUid === undefined ? {} : { expectedUid }),
  });
  if (!local.verified) return local;
  if (local.sizeBytes !== signed.manifest.sizeBytes) return reject("runtime_manifest_size_mismatch");

  return {
    verified: true,
    launchAllowed: false,
    status: "trusted_runtime_binary_verified_not_executable",
    manifest: signed.manifest,
    binary: {
      sha256: local.sha256,
      sizeBytes: local.sizeBytes,
      ownerUid: local.ownerUid,
    },
    reason: "Signed release metadata and local binary bytes match. Trust-anchor provisioning, post-verification immutability, dependency verification, sandboxing and execution remain separate requirements.",
  };
}

export const RUNTIME_MANIFEST_MAX_BYTES = MAX_MANIFEST_BYTES;

/**
 * Uses the locally provisioned trust anchor instead of accepting key material
 * from the caller, a job envelope or a remote manifest.
 */
export async function verifyConfiguredRuntimeBinary(manifestJson, {
  executablePath,
  expectedUid,
  now = new Date(),
} = {}) {
  const anchor = await loadRuntimeTrustAnchor();
  if (!anchor.trusted) return reject(anchor.reason || "runtime_trust_anchor_unavailable");
  return verifyTrustedRuntimeBinary(manifestJson, {
    executablePath,
    expectedUid,
    trustedRegistryPublicKey: anchor.publicKeyPem,
    trustedRegistryKeyFingerprintSha256: anchor.fingerprintSha256,
    now,
  });
}
