import path from "node:path";
import { constants } from "node:fs";
import { mkdir, lstat, open, chmod, realpath } from "node:fs/promises";
import {
  createHash,
  createPublicKey,
  timingSafeEqual,
} from "node:crypto";
import { CONFIG_PATH } from "./local-policy.mjs";

const TRUST_DIRECTORY = path.dirname(CONFIG_PATH);
export const RUNTIME_TRUST_PATH = path.join(TRUST_DIRECTORY, "runtime-trust-anchor.json");
const MAX_TRUST_BYTES = 8 * 1024;
const SCHEMA_VERSION = 1;
const FIELDS = ["schemaVersion", "algorithm", "publicKeyPem", "fingerprintSha256", "provisionedAt"];

function fail(reason) {
  return { trusted: false, status: "rejected", reason };
}

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  return "{" + Object.keys(value).sort().map((key) =>
    JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";
}

function fingerprintFor(pem) {
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== "ed25519") throw new Error("runtime_trust_key_must_be_ed25519");
  return createHash("sha256")
    .update(key.export({ type: "spki", format: "der" }))
    .digest("hex");
}

function validateFingerprint(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);
}

async function ensurePrivateDirectory() {
  if (process.platform === "win32") throw new Error("windows_native_acl_verifier_required");
  await mkdir(TRUST_DIRECTORY, { recursive: true, mode: 0o700 });
  const resolvedDirectory = await realpath(TRUST_DIRECTORY);
  if (resolvedDirectory !== path.resolve(TRUST_DIRECTORY)) {
    throw new Error("runtime_trust_directory_path_not_canonical");
  }
  const info = await lstat(TRUST_DIRECTORY);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("runtime_trust_directory_not_real_directory");
  if (info.uid !== process.getuid()) throw new Error("runtime_trust_directory_owner_mismatch");
  const parentInfo = await lstat(path.dirname(TRUST_DIRECTORY));
  if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink()) {
    throw new Error("runtime_trust_parent_not_real_directory");
  }
  const parentIsOwned = parentInfo.uid === process.getuid();
  const parentIsSticky = (parentInfo.mode & 0o1000) !== 0;
  if (!parentIsOwned && !parentIsSticky) throw new Error("runtime_trust_parent_owner_untrusted");
  if (!parentIsSticky && (parentInfo.mode & 0o022) !== 0) {
    throw new Error("runtime_trust_parent_permissions_too_open");
  }
  await chmod(TRUST_DIRECTORY, 0o700);
  const secured = await lstat(TRUST_DIRECTORY);
  if ((secured.mode & 0o077) !== 0) throw new Error("runtime_trust_directory_permissions_too_open");
}

function decodeRecord(raw) {
  if (Buffer.byteLength(raw, "utf8") > MAX_TRUST_BYTES) throw new Error("runtime_trust_record_too_large");
  let record;
  try {
    record = JSON.parse(raw);
  } catch {
    throw new Error("runtime_trust_record_json_invalid");
  }
  if (!record || typeof record !== "object" || Array.isArray(record)
    || canonicalJson(record) !== raw
    || Object.keys(record).length !== FIELDS.length
    || Object.keys(record).some((key) => !FIELDS.includes(key))) {
    throw new Error("runtime_trust_record_not_canonical_or_schema_invalid");
  }
  if (record.schemaVersion !== SCHEMA_VERSION || record.algorithm !== "Ed25519"
    || typeof record.publicKeyPem !== "string" || record.publicKeyPem.length > 4096
    || !validateFingerprint(record.fingerprintSha256)
    || typeof record.provisionedAt !== "string"
    || !Number.isFinite(Date.parse(record.provisionedAt))
    || new Date(record.provisionedAt).toISOString() !== record.provisionedAt) {
    throw new Error("runtime_trust_record_fields_invalid");
  }
  const actual = fingerprintFor(record.publicKeyPem);
  const expectedBytes = Buffer.from(record.fingerprintSha256, "hex");
  const actualBytes = Buffer.from(actual, "hex");
  if (expectedBytes.length !== actualBytes.length || !timingSafeEqual(expectedBytes, actualBytes)) {
    throw new Error("runtime_trust_record_fingerprint_mismatch");
  }
  return Object.freeze({
    trusted: true,
    algorithm: record.algorithm,
    publicKeyPem: record.publicKeyPem,
    fingerprintSha256: actual,
    provisionedAt: record.provisionedAt,
  });
}

/**
 * First-use provisioning requires an independently obtained fingerprint and
 * an explicit matching confirmation. It is not a remote bootstrap protocol:
 * the operator must verify the fingerprint through a trusted out-of-band channel.
 */
export async function provisionRuntimeTrustAnchor({
  publicKeyPem,
  expectedFingerprintSha256,
  confirmationFingerprintSha256,
} = {}) {
  if (process.platform === "win32") return fail("windows_native_acl_verifier_required");
  if (typeof publicKeyPem !== "string" || publicKeyPem.length < 1 || publicKeyPem.length > 4096
    || !validateFingerprint(expectedFingerprintSha256)
    || !validateFingerprint(confirmationFingerprintSha256)) {
    return fail("runtime_trust_provisioning_input_invalid");
  }
  let actualFingerprint;
  try {
    actualFingerprint = fingerprintFor(publicKeyPem);
  } catch (error) {
    return fail(error instanceof Error ? error.message : "runtime_trust_public_key_invalid");
  }
  const expected = Buffer.from(expectedFingerprintSha256, "hex");
  const actual = Buffer.from(actualFingerprint, "hex");
  const confirmation = Buffer.from(confirmationFingerprintSha256, "hex");
  if (!timingSafeEqual(actual, expected)) return fail("runtime_trust_fingerprint_does_not_match_key");
  if (!timingSafeEqual(expected, confirmation)) return fail("runtime_trust_fingerprint_confirmation_mismatch");

  try {
    await ensurePrivateDirectory();
    const record = {
      schemaVersion: SCHEMA_VERSION,
      algorithm: "Ed25519",
      publicKeyPem,
      fingerprintSha256: actualFingerprint,
      provisionedAt: new Date().toISOString(),
    };
    const raw = canonicalJson(record);
    const handle = await open(
      RUNTIME_TRUST_PATH,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    try {
      await handle.writeFile(raw, { encoding: "utf8" });
      await handle.sync();
    } finally {
      await handle.close();
    }
    const info = await lstat(RUNTIME_TRUST_PATH);
    if (!info.isFile() || info.isSymbolicLink() || info.uid !== process.getuid()
      || (info.mode & 0o077) !== 0 || info.size > MAX_TRUST_BYTES) {
      throw new Error("runtime_trust_file_security_check_failed");
    }
    return decodeRecord(raw);
  } catch (error) {
    return fail(error?.code === "EEXIST"
      ? "runtime_trust_anchor_already_provisioned"
      : error instanceof Error ? error.message : "runtime_trust_provisioning_failed");
  }
}

export async function loadRuntimeTrustAnchor() {
  if (process.platform === "win32") return fail("windows_native_acl_verifier_required");
  let handle;
  try {
    const directoryInfo = await lstat(TRUST_DIRECTORY);
    const parentInfo = await lstat(path.dirname(TRUST_DIRECTORY));
    const parentOwned = parentInfo.uid === process.getuid();
    const parentSticky = (parentInfo.mode & 0o1000) !== 0;
    if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()
      || directoryInfo.uid !== process.getuid() || (directoryInfo.mode & 0o077) !== 0
      || await realpath(TRUST_DIRECTORY) !== path.resolve(TRUST_DIRECTORY)
      || !parentInfo.isDirectory() || parentInfo.isSymbolicLink()
      || (!parentOwned && !parentSticky)
      || (!parentSticky && (parentInfo.mode & 0o022) !== 0)) {
      return fail("runtime_trust_directory_security_check_failed");
    }
    const info = await lstat(RUNTIME_TRUST_PATH);
    if (!info.isFile() || info.isSymbolicLink()) return fail("runtime_trust_file_not_regular");
    if (info.uid !== process.getuid()) return fail("runtime_trust_file_owner_mismatch");
    if ((info.mode & 0o077) !== 0) return fail("runtime_trust_file_permissions_too_open");
    if (info.size > MAX_TRUST_BYTES) return fail("runtime_trust_record_too_large");
    handle = await open(RUNTIME_TRUST_PATH, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino
      || opened.uid !== process.getuid() || (opened.mode & 0o077) !== 0
      || opened.size !== info.size) {
      return fail("runtime_trust_file_changed_during_open");
    }
    const raw = await handle.readFile({ encoding: "utf8" });
    const after = await handle.stat();
    if (after.dev !== opened.dev || after.ino !== opened.ino || after.size !== opened.size
      || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs) {
      return fail("runtime_trust_file_changed_during_read");
    }
    return decodeRecord(raw);
  } catch (error) {
    return fail(error?.code === "ENOENT"
      ? "runtime_trust_anchor_not_provisioned"
      : error instanceof Error ? error.message : "runtime_trust_load_failed");
  } finally {
    await handle?.close().catch(() => {});
  }
}

export const RUNTIME_TRUST_RECORD_MAX_BYTES = MAX_TRUST_BYTES;
