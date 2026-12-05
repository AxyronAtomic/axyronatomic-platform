import path from "node:path";
import { constants } from "node:fs";
import { open, lstat, realpath } from "node:fs/promises";
import { createHash, createPublicKey, timingSafeEqual, verify as verifySignature } from "node:crypto";

const MAX_MANIFEST_BYTES = 16 * 1024;
const SIGNING_CONTEXT = "AXYRON-COMPUTE-MODEL-MANIFEST-V1\n";
const DEFAULT_MAX_MODEL_BYTES = 100 * 1024 * 1024 * 1024;
const SHA256_PATTERN = /^[a-f0-9]{64}$/i;
const MODEL_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const VERSION_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}$/;
const RUNTIMES = new Set(["llama.cpp", "vllm"]);
const MANIFEST_FIELDS = [
  "schemaVersion", "modelId", "modelVersion", "sha256", "sizeBytes",
  "fileName", "runtime", "licenseId", "licenseStatus", "issuedAt",
  "expiresAt", "signature",
];

function reject(reason) {
  return { verified: false, launchAllowed: false, status: "rejected", reason };
}

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((key) => JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";
}

function exactKeys(value, expected) {
  const keys = Object.keys(value);
  return keys.length === expected.length && keys.every((key) => expected.includes(key));
}

function canonicalTimestamp(value) {
  if (typeof value !== "string") return null;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  try {
    return new Date(timestamp).toISOString() === value ? timestamp : null;
  } catch {
    return null;
  }
}

function validFileName(value) {
  return typeof value === "string"
    && value.length > 0
    && value.length <= 180
    && value !== "."
    && value !== ".."
    && !value.includes("..")
    && !/[\/\\\0]/.test(value)
    && path.basename(value) === value;
}

export function verifySignedModelManifest(manifestJson, {
  trustedRegistryPublicKey,
  trustedRegistryKeyFingerprintSha256,
  now = new Date(),
  maxModelBytes = DEFAULT_MAX_MODEL_BYTES,
} = {}) {
  if (typeof manifestJson !== "string" || Buffer.byteLength(manifestJson, "utf8") > MAX_MANIFEST_BYTES) {
    return reject("manifest_missing_or_too_large");
  }
  if (typeof trustedRegistryPublicKey !== "string" || !trustedRegistryPublicKey.trim()) {
    return reject("trusted_registry_public_key_missing");
  }
  if (typeof trustedRegistryKeyFingerprintSha256 !== "string" || !SHA256_PATTERN.test(trustedRegistryKeyFingerprintSha256)) {
    return reject("trusted_registry_key_fingerprint_missing_or_invalid");
  }
  if (!Number.isSafeInteger(maxModelBytes) || maxModelBytes < 1) return reject("max_model_size_invalid");

  let manifest;
  try {
    manifest = JSON.parse(manifestJson);
  } catch {
    return reject("manifest_json_invalid");
  }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return reject("manifest_fields_invalid");
  if (canonicalJson(manifest) !== manifestJson) return reject("manifest_json_not_canonical");
  if (!exactKeys(manifest, MANIFEST_FIELDS)) return reject("manifest_fields_invalid");

  if (manifest.schemaVersion !== 1) return reject("manifest_version_unsupported");
  if (typeof manifest.modelId !== "string" || !MODEL_ID_PATTERN.test(manifest.modelId)) return reject("model_id_invalid");
  if (typeof manifest.modelVersion !== "string" || !VERSION_PATTERN.test(manifest.modelVersion)) return reject("model_version_invalid");
  if (typeof manifest.sha256 !== "string" || !SHA256_PATTERN.test(manifest.sha256)) return reject("model_digest_invalid");
  if (!Number.isSafeInteger(manifest.sizeBytes) || manifest.sizeBytes < 1 || manifest.sizeBytes > maxModelBytes) {
    return reject("model_size_out_of_policy");
  }
  if (!validFileName(manifest.fileName)) return reject("model_filename_invalid");
  if (!RUNTIMES.has(manifest.runtime)) return reject("model_runtime_unsupported");
  if (typeof manifest.licenseId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(manifest.licenseId)) {
    return reject("model_license_id_invalid");
  }
  if (manifest.licenseStatus !== "approved") return reject("model_license_not_approved");

  const issuedAt = canonicalTimestamp(manifest.issuedAt);
  const expiresAt = canonicalTimestamp(manifest.expiresAt);
  const current = now instanceof Date ? now.getTime() : NaN;
  if (issuedAt === null || expiresAt === null || !Number.isFinite(current)) return reject("manifest_time_invalid");
  if (issuedAt > current + 30_000) return reject("manifest_issued_in_future");
  if (expiresAt <= current) return reject("manifest_expired");
  if (expiresAt <= issuedAt || expiresAt - issuedAt > 30 * 24 * 60 * 60 * 1000) {
    return reject("manifest_lifetime_invalid");
  }

  if (typeof manifest.signature !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(manifest.signature)) {
    return reject("manifest_signature_encoding_invalid");
  }

  const signature = Buffer.from(manifest.signature, "base64");
  if (signature.length !== 64 || signature.toString("base64") !== manifest.signature) {
    return reject("manifest_signature_encoding_invalid");
  }

  const { signature: ignored, ...signedFields } = manifest;
  let valid = false;
  try {
    const publicKey = createPublicKey(trustedRegistryPublicKey);
    if (publicKey.asymmetricKeyType !== "ed25519") return reject("registry_key_must_be_ed25519");
    const actualFingerprint = createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest();
    const expectedFingerprint = Buffer.from(trustedRegistryKeyFingerprintSha256, "hex");
    if (expectedFingerprint.length !== actualFingerprint.length
      || !timingSafeEqual(actualFingerprint, expectedFingerprint)) return reject("registry_key_fingerprint_mismatch");
    valid = verifySignature(null, Buffer.from(SIGNING_CONTEXT + canonicalJson(signedFields), "utf8"), publicKey, signature);
  } catch {
    return reject("registry_public_key_invalid");
  }
  if (!valid) return reject("manifest_signature_invalid");

  return {
    verified: true,
    launchAllowed: false,
    status: "manifest_verified",
    manifest: Object.freeze({
      modelId: manifest.modelId,
      modelVersion: manifest.modelVersion,
      sha256: manifest.sha256.toLowerCase(),
      sizeBytes: manifest.sizeBytes,
      fileName: manifest.fileName,
      runtime: manifest.runtime,
      licenseId: manifest.licenseId,
      issuedAt: manifest.issuedAt,
      expiresAt: manifest.expiresAt,
    }),
    reason: "Signature and metadata are valid. Artifact bytes and runtime isolation have not yet been verified.",
  };
}

async function hashOpenedFile(handle, expectedSize) {
  const before = await handle.stat({ bigint: true });
  if (!before.isFile()) throw new Error("model_artifact_not_regular_file");
  if (before.size !== BigInt(expectedSize)) throw new Error("model_artifact_size_mismatch");

  const hash = createHash("sha256");
  const chunk = Buffer.allocUnsafe(1024 * 1024);
  let position = 0;
  while (true) {
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
    if (bytesRead === 0) break;
    hash.update(chunk.subarray(0, bytesRead));
    position += bytesRead;
    if (position > expectedSize) throw new Error("model_artifact_grew_during_verification");
  }

  const after = await handle.stat({ bigint: true });
  if (position !== expectedSize
    || before.dev !== after.dev
    || before.ino !== after.ino
    || before.size !== after.size
    || before.mtimeNs !== after.mtimeNs
    || before.ctimeNs !== after.ctimeNs) {
    throw new Error("model_artifact_changed_during_verification");
  }
  return hash.digest("hex");
}

export async function verifyModelArtifact(manifestJson, {
  modelRoot,
  trustedRegistryPublicKey,
  trustedRegistryKeyFingerprintSha256,
  now = new Date(),
  maxModelBytes = DEFAULT_MAX_MODEL_BYTES,
} = {}) {
  const signed = verifySignedModelManifest(manifestJson, {
    trustedRegistryPublicKey,
    trustedRegistryKeyFingerprintSha256,
    now,
    maxModelBytes,
  });
  if (!signed.verified) return signed;
  if (typeof modelRoot !== "string" || !path.isAbsolute(modelRoot)) return reject("model_root_must_be_absolute");

  let root;
  let filePath;
  let handle;
  try {
    root = await realpath(modelRoot);
    if (root !== path.resolve(modelRoot)) return reject("model_root_symlink_not_allowed");
    const rootInfo = await lstat(root);
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) return reject("model_root_not_directory");

    filePath = path.join(root, signed.manifest.fileName);
    if (path.dirname(filePath) !== root) return reject("model_path_escapes_root");
    const fileInfo = await lstat(filePath);
    if (!fileInfo.isFile() || fileInfo.isSymbolicLink()) return reject("model_artifact_not_regular_file");

    handle = await open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const digest = await hashOpenedFile(handle, signed.manifest.sizeBytes);
    if (digest !== signed.manifest.sha256) return reject("model_artifact_digest_mismatch");

    return {
      verified: true,
      launchAllowed: false,
      status: "artifact_verified_not_executable",
      manifest: signed.manifest,
      sha256: digest,
      sizeBytes: signed.manifest.sizeBytes,
      reason: "Signed license metadata and artifact bytes verified. This does not establish immutable storage, runtime authenticity, sandbox isolation or permission to execute.",
    };
  } catch (error) {
    return reject(error instanceof Error ? error.message : "model_artifact_verification_failed");
  } finally {
    await handle?.close().catch(() => {});
  }
}

export const MODEL_MANIFEST_MAX_BYTES = MAX_MANIFEST_BYTES;
