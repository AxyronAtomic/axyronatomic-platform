import path from "node:path";
import { constants } from "node:fs";
import { mkdir, lstat, open, chmod, realpath, rename, unlink } from "node:fs/promises";
import {
  createHash,
  createPublicKey,
  timingSafeEqual,
  verify as verifySignature,
  randomUUID,
} from "node:crypto";
import { CONFIG_PATH } from "./local-policy.mjs";

const TRUST_DIRECTORY = path.dirname(CONFIG_PATH);
export const RUNTIME_TRUST_PATH = path.join(TRUST_DIRECTORY, "runtime-trust-anchor.json");
const MAX_TRUST_BYTES = 8 * 1024;
const MAX_TRANSITION_BYTES = 8 * 1024;
const SCHEMA_VERSION = 2;
const LEGACY_SCHEMA_VERSION = 1;
const RECORD_FIELDS = [
  "schemaVersion", "algorithm", "publicKeyPem", "fingerprintSha256",
  "provisionedAt", "generation", "status", "revokedAt",
];
const TRANSITION_CONTEXT = "AXYRON-COMPUTE-TRUST-TRANSITION-V1\n";
const TRANSITION_FIELDS = [
  "schemaVersion", "action", "fromFingerprintSha256", "toPublicKeyPem",
  "toFingerprintSha256", "generation", "issuedAt", "expiresAt", "signature",
];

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

function validFingerprint(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);
}

function sameFingerprint(left, right) {
  if (!validFingerprint(left) || !validFingerprint(right)) return false;
  return timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
}

function isoTimestamp(value) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return false;
  try {
    return new Date(value).toISOString() === value;
  } catch {
    return false;
  }
}

async function verifyTrustDirectory() {
  if (process.platform === "win32") throw new Error("windows_native_acl_verifier_required");
  const resolvedDirectory = await realpath(TRUST_DIRECTORY);
  if (resolvedDirectory !== path.resolve(TRUST_DIRECTORY)) {
    throw new Error("runtime_trust_directory_path_not_canonical");
  }
  const info = await lstat(TRUST_DIRECTORY);
  const parentInfo = await lstat(path.dirname(TRUST_DIRECTORY));
  const parentOwned = parentInfo.uid === process.getuid();
  const parentSticky = (parentInfo.mode & 0o1000) !== 0;
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid()
    || (info.mode & 0o077) !== 0
    || !parentInfo.isDirectory() || parentInfo.isSymbolicLink()
    || (!parentOwned && !parentSticky)
    || (!parentSticky && (parentInfo.mode & 0o022) !== 0)) {
    throw new Error("runtime_trust_directory_security_check_failed");
  }
}

async function ensurePrivateDirectory() {
  if (process.platform === "win32") throw new Error("windows_native_acl_verifier_required");
  await mkdir(TRUST_DIRECTORY, { recursive: true, mode: 0o700 });
  const resolvedDirectory = await realpath(TRUST_DIRECTORY);
  if (resolvedDirectory !== path.resolve(TRUST_DIRECTORY)) {
    throw new Error("runtime_trust_directory_path_not_canonical");
  }
  const info = await lstat(TRUST_DIRECTORY);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid()) {
    throw new Error("runtime_trust_directory_owner_or_type_invalid");
  }
  const parentInfo = await lstat(path.dirname(TRUST_DIRECTORY));
  const parentOwned = parentInfo.uid === process.getuid();
  const parentSticky = (parentInfo.mode & 0o1000) !== 0;
  if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink()
    || (!parentOwned && !parentSticky)
    || (!parentSticky && (parentInfo.mode & 0o022) !== 0)) {
    throw new Error("runtime_trust_parent_security_check_failed");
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
    || canonicalJson(record) !== raw) {
    throw new Error("runtime_trust_record_not_canonical");
  }

  if (record.schemaVersion === LEGACY_SCHEMA_VERSION) {
    const legacyFields = ["schemaVersion", "algorithm", "publicKeyPem", "fingerprintSha256", "provisionedAt"];
    if (Object.keys(record).length !== legacyFields.length
      || Object.keys(record).some((key) => !legacyFields.includes(key))) {
      throw new Error("runtime_trust_legacy_schema_invalid");
    }
    const actual = fingerprintFor(record.publicKeyPem);
    if (record.algorithm !== "Ed25519" || !validFingerprint(record.fingerprintSha256)
      || !sameFingerprint(actual, record.fingerprintSha256) || !isoTimestamp(record.provisionedAt)) {
      throw new Error("runtime_trust_legacy_record_invalid");
    }
    return Object.freeze({
      trusted: true, algorithm: "Ed25519", publicKeyPem: record.publicKeyPem,
      fingerprintSha256: actual, provisionedAt: record.provisionedAt,
      generation: 0, status: "active", revokedAt: null, legacySchema: true,
    });
  }

  if (record.schemaVersion !== SCHEMA_VERSION
    || Object.keys(record).length !== RECORD_FIELDS.length
       || Object.keys(record).some((key) => !RECORD_FIELDS.includes(key))
    || record.algorithm !== "Ed25519"
    || typeof record.publicKeyPem !== "string" || record.publicKeyPem.length > 4096
    || !validFingerprint(record.fingerprintSha256)
    || !isoTimestamp(record.provisionedAt)
    || !Number.isSafeInteger(record.generation) || record.generation < 1
    || !["active", "revoked"].includes(record.status)
    || !(record.revokedAt === null || isoTimestamp(record.revokedAt))
    || (record.status === "active" && record.revokedAt !== null)
    || (record.status === "revoked" && record.revokedAt === null)) {
    throw new Error("runtime_trust_record_fields_invalid");
  }
  const actual = fingerprintFor(record.publicKeyPem);
  if (!sameFingerprint(actual, record.fingerprintSha256)) {
    throw new Error("runtime_trust_record_fingerprint_mismatch");
  }
  return Object.freeze({
    trusted: record.status === "active",
    algorithm: record.algorithm,
    publicKeyPem: record.publicKeyPem,
    fingerprintSha256: actual,
    provisionedAt: record.provisionedAt,
    generation: record.generation,
    status: record.status,
    revokedAt: record.revokedAt,
    legacySchema: false,
  });
}

async function readTrustRecord() {
  let handle;
  try {
    await verifyTrustDirectory();
    const info = await lstat(RUNTIME_TRUST_PATH);
    if (!info.isFile() || info.isSymbolicLink()) return fail("runtime_trust_file_not_regular");
    if (info.uid !== process.getuid()) return fail("runtime_trust_file_owner_mismatch");
    if ((info.mode & 0o077) !== 0) return fail("runtime_trust_file_permissions_too_open");
    if (info.size > MAX_TRUST_BYTES) return fail("runtime_trust_record_too_large");
    handle = await open(RUNTIME_TRUST_PATH, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino
      || opened.uid !== process.getuid() || (opened.mode & 0o077) !== 0
      || opened.size !== info.size) return fail("runtime_trust_file_changed_during_open");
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

async function writeTrustRecord(record, { requireAbsent = false, expectedCurrent = null } = {}) {
  await ensurePrivateDirectory();
  const raw = canonicalJson(record);
  if (Buffer.byteLength(raw, "utf8") > MAX_TRUST_BYTES) throw new Error("runtime_trust_record_too_large");
  const lockPath = path.join(TRUST_DIRECTORY, ".runtime-trust.lock");
  let lock;
  let temporaryPath;
  try {
    lock = await open(lockPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL
      | (constants.O_NOFOLLOW ?? 0), 0o600);
    await lock.writeFile(JSON.stringify({ pid: process.pid, nonce: randomUUID() }));
    await lock.sync();
    if (requireAbsent) {
      const existing = await lstat(RUNTIME_TRUST_PATH).then(() => true).catch((error) => {
        if (error?.code === "ENOENT") return false;
        throw error;
      });
      if (existing) throw new Error("runtime_trust_anchor_already_provisioned");
    }
    if (expectedCurrent) {
      const latest = await readTrustRecord();
      if (!latest.trusted || latest.generation !== expectedCurrent.generation
        || !sameFingerprint(latest.fingerprintSha256, expectedCurrent.fingerprintSha256)) {
        throw new Error("runtime_trust_anchor_changed_before_transition");
      }
    }
    temporaryPath = path.join(TRUST_DIRECTORY, `.runtime-trust.${randomUUID()}.tmp`);
    const file = await open(temporaryPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL
      | (constants.O_NOFOLLOW ?? 0), 0o600);
    try {
      await file.writeFile(raw, { encoding: "utf8" });
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporaryPath, RUNTIME_TRUST_PATH);
    temporaryPath = null;
    await chmod(RUNTIME_TRUST_PATH, 0o600);
    const directory = await open(TRUST_DIRECTORY, constants.O_RDONLY);
    try { await directory.sync(); } finally { await directory.close(); }
    return decodeRecord(raw);
  } finally {
    if (temporaryPath) await unlink(temporaryPath).catch(() => {});
    await lock?.close().catch(() => {});
    if (lock) await unlink(lockPath).catch(() => {});
  }
}

function makeRecord({ publicKeyPem, fingerprintSha256, provisionedAt, generation, status = "active", revokedAt = null }) {
  return {
    schemaVersion: SCHEMA_VERSION,
    algorithm: "Ed25519",
    publicKeyPem,
    fingerprintSha256,
    provisionedAt,
    generation,
    status,
    revokedAt,
  };
}

export async function provisionRuntimeTrustAnchor({
  publicKeyPem,
  expectedFingerprintSha256,
  confirmationFingerprintSha256,
} = {}) {
  if (process.platform === "win32") return fail("windows_native_acl_verifier_required");
  if (typeof publicKeyPem !== "string" || publicKeyPem.length < 1 || publicKeyPem.length > 4096
    || !validFingerprint(expectedFingerprintSha256)
    || !validFingerprint(confirmationFingerprintSha256)) return fail("runtime_trust_provisioning_input_invalid");
  let actualFingerprint;
  try { actualFingerprint = fingerprintFor(publicKeyPem); }
  catch (error) { return fail(error instanceof Error ? error.message : "runtime_trust_public_key_invalid"); }
  if (!sameFingerprint(actualFingerprint, expectedFingerprintSha256)) return fail("runtime_trust_fingerprint_does_not_match_key");
  if (!sameFingerprint(expectedFingerprintSha256, confirmationFingerprintSha256)) {
    return fail("runtime_trust_fingerprint_confirmation_mismatch");
  }
  try {
    return await writeTrustRecord(makeRecord({
      publicKeyPem,
      fingerprintSha256: actualFingerprint,
      provisionedAt: new Date().toISOString(),
      generation: 1,
    }), { requireAbsent: true });
  } catch (error) {
    return fail(error instanceof Error ? error.message : "runtime_trust_provisioning_failed");
  }
}

function verifyTransition(transition, current, now = new Date()) {
  if (typeof transition !== "object" || transition === null || Array.isArray(transition)) {
    return { ok: false, reason: "runtime_trust_transition_schema_invalid" };
  }
  const { rawCanonical, ...signedTransition } = transition;
  if (typeof rawCanonical !== "string"
    || Buffer.byteLength(rawCanonical, "utf8") > MAX_TRANSITION_BYTES
    || canonicalJson(signedTransition) !== rawCanonical
    || Object.keys(signedTransition).length !== TRANSITION_FIELDS.length
    || Object.keys(signedTransition).some((key) => !TRANSITION_FIELDS.includes(key))) {
    return { ok: false, reason: "runtime_trust_transition_schema_invalid" };
  }
  if (signedTransition.schemaVersion !== 1
    || !["rotate", "revoke"].includes(signedTransition.action)
    || !sameFingerprint(signedTransition.fromFingerprintSha256, current.fingerprintSha256)
    || !Number.isSafeInteger(signedTransition.generation)
    || signedTransition.generation !== current.generation + 1
    || !isoTimestamp(signedTransition.issuedAt) || !isoTimestamp(signedTransition.expiresAt)) {
    return { ok: false, reason: "runtime_trust_transition_fields_invalid" };
  }
  const issued = Date.parse(signedTransition.issuedAt);
  const expires = Date.parse(signedTransition.expiresAt);
  const currentTime = now.getTime();
  if (issued > currentTime + 30_000 || expires <= currentTime || expires <= issued
    || expires - issued > 7 * 24 * 60 * 60 * 1000) {
    return { ok: false, reason: "runtime_trust_transition_expired_or_time_invalid" };
  }
  if (signedTransition.action === "rotate") {
    if (typeof signedTransition.toPublicKeyPem !== "string"
      || signedTransition.toPublicKeyPem.length < 1 || signedTransition.toPublicKeyPem.length > 4096
      || !validFingerprint(signedTransition.toFingerprintSha256)) {
      return { ok: false, reason: "runtime_trust_rotation_target_invalid" };
    }
    try {
      if (!sameFingerprint(fingerprintFor(signedTransition.toPublicKeyPem), signedTransition.toFingerprintSha256)) {
        return { ok: false, reason: "runtime_trust_rotation_fingerprint_mismatch" };
      }
    } catch {
      return { ok: false, reason: "runtime_trust_rotation_public_key_invalid" };
    }
  } else if (signedTransition.toPublicKeyPem !== null || signedTransition.toFingerprintSha256 !== null) {
    return { ok: false, reason: "runtime_trust_revocation_target_must_be_null" };
  }

  if (typeof signedTransition.signature !== "string"
    || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(signedTransition.signature)) {
    return { ok: false, reason: "runtime_trust_transition_signature_encoding_invalid" };
  }
  const signature = Buffer.from(signedTransition.signature, "base64");
  if (signature.length !== 64 || signature.toString("base64") !== signedTransition.signature) {
    return { ok: false, reason: "runtime_trust_transition_signature_encoding_invalid" };
  }
  const { signature: ignored, ...payload } = signedTransition;
  try {
    const valid = verifySignature(null,
      Buffer.from(TRANSITION_CONTEXT + canonicalJson(payload), "utf8"),
      createPublicKey(current.publicKeyPem), signature);
    if (!valid) return { ok: false, reason: "runtime_trust_transition_signature_invalid" };
  } catch {
    return { ok: false, reason: "runtime_trust_transition_signature_invalid" };
  }
  return { ok: true, transition: signedTransition };
}

async function applyTrustTransition(transitionJson, { confirmationFingerprintSha256, now = new Date(), expectedAction } = {}) {
  if (process.platform === "win32") return fail("windows_native_acl_verifier_required");
  if (typeof transitionJson !== "string" || Buffer.byteLength(transitionJson, "utf8") > MAX_TRANSITION_BYTES) {
    return fail("runtime_trust_transition_missing_or_too_large");
  }
  let parsed;
  try { parsed = JSON.parse(transitionJson); }
  catch { return fail("runtime_trust_transition_json_invalid"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)
    || canonicalJson(parsed) !== transitionJson) return fail("runtime_trust_transition_not_canonical");
  const current = await readTrustRecord();
  if (!current.trusted) return fail(current.reason || "runtime_trust_anchor_not_active");
  const checked = verifyTransition({ ...parsed, rawCanonical: canonicalJson(parsed) }, current, now);
  if (!checked.ok) return fail(checked.reason);
  const transition = checked.transition;
  if (transition.action !== expectedAction) return fail("runtime_trust_transition_action_mismatch");

  if (transition.action === "rotate") {
    if (!sameFingerprint(transition.toFingerprintSha256, confirmationFingerprintSha256)) {
      return fail("runtime_trust_rotation_confirmation_mismatch");
    }
    try {
      return await writeTrustRecord(makeRecord({
        publicKeyPem: transition.toPublicKeyPem,
        fingerprintSha256: transition.toFingerprintSha256,
        provisionedAt: current.provisionedAt,
        generation: transition.generation,
      }), { expectedCurrent: current });
    } catch (error) {
      return fail(error instanceof Error ? error.message : "runtime_trust_rotation_write_failed");
    }
  }

  try {
    const revoked = await writeTrustRecord(makeRecord({
      publicKeyPem: current.publicKeyPem,
      fingerprintSha256: current.fingerprintSha256,
      provisionedAt: current.provisionedAt,
      generation: transition.generation,
      status: "revoked",
      revokedAt: transition.issuedAt,
    }), { expectedCurrent: current });
    return { ...revoked, applied: true };
  } catch (error) {
    return fail(error instanceof Error ? error.message : "runtime_trust_revocation_write_failed");
  }
}

export async function rotateRuntimeTrustAnchor(transitionJson, options = {}) {
  return applyTrustTransition(transitionJson, { ...options, expectedAction: "rotate" });
}

export async function revokeRuntimeTrustAnchor(transitionJson, options = {}) {
  return applyTrustTransition(transitionJson, { ...options, expectedAction: "revoke" });
}

export async function loadRuntimeTrustAnchor() {
  const result = await readTrustRecord();
  if (result.status === "revoked") {
    return Object.freeze({
      trusted: false,
      status: "revoked",
      fingerprintSha256: result.fingerprintSha256,
      provisionedAt: result.provisionedAt,
      generation: result.generation,
      revokedAt: result.revokedAt,
      reason: "runtime_trust_anchor_revoked",
    });
  }
  if (!result.trusted) return result;
  return Object.freeze({
    trusted: true,
    status: result.status,
    algorithm: result.algorithm,
    publicKeyPem: result.publicKeyPem,
    fingerprintSha256: result.fingerprintSha256,
    provisionedAt: result.provisionedAt,
    generation: result.generation,
  });
}

export const RUNTIME_TRUST_RECORD_MAX_BYTES = MAX_TRUST_BYTES;
export const RUNTIME_TRUST_TRANSITION_MAX_BYTES = MAX_TRANSITION_BYTES;
