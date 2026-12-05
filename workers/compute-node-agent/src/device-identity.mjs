import path from "node:path";
import { constants } from "node:fs";
import { mkdir, open, lstat, realpath, unlink } from "node:fs/promises";
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign as signBytes,
} from "node:crypto";
import { CONFIG_PATH } from "./local-policy.mjs";

const DEFAULT_DIRECTORY = path.dirname(CONFIG_PATH);
const IDENTITY_FILE = "device-identity.json";
const MAX_IDENTITY_BYTES = 8 * 1024;
const MAX_SIGNED_PAYLOAD_BYTES = 8 * 1024;
const DOMAIN = "AXYRON-COMPUTE-DEVICE-IDENTITY-V1\n";
const DIRECTORY_FLAGS = constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0);
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  return "{" + Object.keys(value).sort().map((key) =>
    JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";
}

function assertJsonValue(value, depth = 0) {
  if (depth > 16) fail("compute_device_identity_payload_depth_exceeded");
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number" && Number.isFinite(value)) return;
  if (Array.isArray(value)) {
    if (value.length > 256) fail("compute_device_identity_payload_array_too_large");
    for (const item of value) assertJsonValue(item, depth + 1);
    return;
  }
  if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const keys = Object.keys(value);
    if (keys.length > 256) fail("compute_device_identity_payload_object_too_large");
    for (const key of keys) assertJsonValue(value[key], depth + 1);
    return;
  }
  fail("compute_device_identity_payload_not_json_safe");
}

function fingerprintFor(publicKey) {
  return createHash("sha256")
    .update(publicKey.export({ type: "spki", format: "der" }))
    .digest("hex");
}

function assertPrivateDirectory(info) {
  if (!info.isDirectory() || info.isSymbolicLink()
    || info.uid !== process.getuid() || (info.mode & 0o077) !== 0) {
    fail("compute_device_identity_directory_security_check_failed");
  }
}

async function ensurePrivateDirectory(directory, { create = false } = {}) {
  if (process.platform === "win32" || typeof process.getuid !== "function") {
    fail("compute_device_identity_windows_native_protection_required");
  }
  if (typeof directory !== "string" || !path.isAbsolute(directory)) {
    fail("compute_device_identity_directory_must_be_absolute");
  }
  const resolvedPath = path.resolve(directory);
  if (create) await mkdir(resolvedPath, { recursive: true, mode: 0o700 });
  const resolved = await realpath(resolvedPath);
  if (resolved !== resolvedPath) fail("compute_device_identity_directory_path_not_canonical");
  const info = await lstat(resolvedPath);
  assertPrivateDirectory(info);
  const parent = await lstat(path.dirname(resolvedPath));
  const parentOwned = parent.uid === process.getuid();
  const parentSticky = (parent.mode & 0o1000) !== 0;
  if (!parent.isDirectory() || parent.isSymbolicLink()
    || (!parentOwned && !parentSticky)
    || (!parentSticky && (parent.mode & 0o022) !== 0)) {
    fail("compute_device_identity_parent_directory_unsafe");
  }
  return resolvedPath;
}

function validateKeyRecord(record) {
  const fields = ["schemaVersion", "algorithm", "privateKeyDerBase64", "publicKeyPem", "fingerprintSha256", "createdAt"];
  if (!record || typeof record !== "object" || Array.isArray(record)
    || Object.keys(record).length !== fields.length
    || Object.keys(record).some((field) => !fields.includes(field))
    || record.schemaVersion !== 1
    || record.algorithm !== "Ed25519"
    || typeof record.privateKeyDerBase64 !== "string"
    || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(record.privateKeyDerBase64)
    || record.privateKeyDerBase64.length > 8192
    || typeof record.publicKeyPem !== "string" || record.publicKeyPem.length > 2048
    || typeof record.fingerprintSha256 !== "string" || !/^[a-f0-9]{64}$/.test(record.fingerprintSha256)
    || typeof record.createdAt !== "string" || !Number.isFinite(Date.parse(record.createdAt))
    || new Date(record.createdAt).toISOString() !== record.createdAt) {
    fail("compute_device_identity_record_invalid");
  }
  const privateKeyDer = Buffer.from(record.privateKeyDerBase64, "base64");
  if (privateKeyDer.toString("base64") !== record.privateKeyDerBase64) {
    fail("compute_device_identity_private_key_encoding_invalid");
  }
  const privateKey = createPrivateKey({ key: privateKeyDer, format: "der", type: "pkcs8" });
  const derivedPublicKey = createPublicKey(privateKey);
  const storedPublicKey = createPublicKey(record.publicKeyPem);
  if (privateKey.asymmetricKeyType !== "ed25519"
    || storedPublicKey.asymmetricKeyType !== "ed25519"
    || fingerprintFor(derivedPublicKey) !== record.fingerprintSha256
    || fingerprintFor(storedPublicKey) !== record.fingerprintSha256) {
    fail("compute_device_identity_key_mismatch");
  }
  return Object.freeze({
    algorithm: "Ed25519",
    fingerprintSha256: record.fingerprintSha256,
    publicKeyPem: record.publicKeyPem,
    createdAt: record.createdAt,
    privateKey,
  });
}

async function readIdentityFile(filePath) {
  const handle = await open(filePath, READ_FLAGS);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.uid !== process.getuid()
      || before.nlink !== 1 || (before.mode & 0o077) !== 0
      || before.size < 1 || before.size > MAX_IDENTITY_BYTES) {
      fail("compute_device_identity_file_security_check_failed");
    }
    const raw = await handle.readFile("utf8");
    const after = await handle.stat();
    const named = await lstat(filePath);
    if (before.dev !== after.dev || before.ino !== after.ino
      || after.dev !== named.dev || after.ino !== named.ino
      || after.uid !== process.getuid() || after.nlink !== 1 || (after.mode & 0o077) !== 0
      || named.uid !== process.getuid() || named.nlink !== 1 || (named.mode & 0o077) !== 0
      || !named.isFile() || named.isSymbolicLink()) {
      fail("compute_device_identity_file_changed_during_read");
    }
    let record;
    try { record = JSON.parse(raw); } catch { fail("compute_device_identity_json_invalid"); }
    if (canonicalJson(record) !== raw) fail("compute_device_identity_json_not_canonical");
    return validateKeyRecord(record);
  } finally {
    await handle.close();
  }
}

async function createIdentityFile(filePath) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" });
  const privateKeyDer = privateKey.export({ type: "pkcs8", format: "der" });
  const record = {
    schemaVersion: 1,
    algorithm: "Ed25519",
    privateKeyDerBase64: privateKeyDer.toString("base64"),
    publicKeyPem,
    fingerprintSha256: fingerprintFor(publicKey),
    createdAt: new Date().toISOString(),
  };
  const raw = canonicalJson(record);
  const handle = await open(filePath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.uid !== process.getuid() || info.nlink !== 1 || (info.mode & 0o077) !== 0) {
      fail("compute_device_identity_file_creation_unsafe");
    }
    await handle.writeFile(raw, "utf8");
    await handle.sync();
  } catch (error) {
    const created = await handle.stat().catch(() => null);
    await handle.close().catch(() => {});
    const named = await lstat(filePath).catch(() => null);
    if (created && named && created.dev === named.dev && created.ino === named.ino) {
      await unlink(filePath).catch(() => {});
    }
    throw error;
  }
  await handle.close();
  const directoryHandle = await open(path.dirname(filePath), DIRECTORY_FLAGS);
  try { await directoryHandle.sync(); } finally { await directoryHandle.close(); }
}

async function loadPrivateIdentity({ directory = DEFAULT_DIRECTORY, createIfMissing = false } = {}) {
  const safeDirectory = await ensurePrivateDirectory(directory, { create: createIfMissing });
  const filePath = path.join(safeDirectory, IDENTITY_FILE);
  try {
    return await readIdentityFile(filePath);
  } catch (error) {
    if (error?.code !== "ENOENT" || !createIfMissing) throw error;
  }
  try {
    await createIdentityFile(filePath);
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
  }
  return readIdentityFile(filePath);
}

export async function getDeviceIdentityStatus(options = {}) {
  try {
    const identity = await loadPrivateIdentity(options);
    return Object.freeze({
      provisioned: true,
      algorithm: identity.algorithm,
      fingerprintSha256: identity.fingerprintSha256,
      publicKeyPem: identity.publicKeyPem,
      createdAt: identity.createdAt,
      privateKeyExported: false,
      platformProtection: "posix_owner_only_file_permissions",
    });
  } catch (error) {
    if (error?.code === "ENOENT") {
      return Object.freeze({ provisioned: false, reason: "device_identity_not_provisioned" });
    }
    throw error;
  }
}

export async function signDevicePayload(payload, options = {}) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)
    || Object.getPrototypeOf(payload) !== Object.prototype) {
    fail("compute_device_identity_payload_invalid");
  }
  assertJsonValue(payload);
  const encoded = canonicalJson(payload);
  if (Buffer.byteLength(encoded, "utf8") > MAX_SIGNED_PAYLOAD_BYTES) {
    fail("compute_device_identity_payload_too_large");
  }
  const identity = await loadPrivateIdentity(options);
  const signature = signBytes(null, Buffer.from(DOMAIN + encoded, "utf8"), identity.privateKey);
  return Object.freeze({
    algorithm: "Ed25519",
    fingerprintSha256: identity.fingerprintSha256,
    signatureBase64Url: signature.toString("base64url"),
  });
}
