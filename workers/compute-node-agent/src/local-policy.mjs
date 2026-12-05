import os from "node:os";
import path from "node:path";
import { constants } from "node:fs";
import { mkdir, open, rename, chmod, unlink, lstat, realpath } from "node:fs/promises";
import { randomUUID } from "node:crypto";

const CONFIG_DIRECTORY = process.env.AXYRON_COMPUTE_CONFIG_DIR?.trim()
  || (process.platform === "win32"
    ? path.join(process.env.LOCALAPPDATA || os.homedir(), "Axyron", "Compute")
    : path.join(os.homedir(), ".config", "axyron-compute"));
export const CONFIG_PATH = path.join(CONFIG_DIRECTORY, "node-policy.json");
const MAX_POLICY_BYTES = 16 * 1024;
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
const DIRECTORY_FLAGS = constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0);

export const DEFAULT_POLICY = Object.freeze({
  schemaVersion: 1,
  consent: {
    accepted: false,
    acceptedAt: null,
    revokedAt: null,
    policyVersion: "2026-12-05",
  },
  enabled: false,
  maxGpuPercent: 50,
  maxTemperatureC: 80,
  maxBandwidthMbps: 10,
  allowWhileOnBattery: false,
  schedule: { timezone: "local", windows: [] },
});

function assertAllowedKeys(value, allowed, label) {
  const unexpected = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unexpected.length) throw new Error(`${label}_unknown_fields`);
}

function isIsoTimestamp(value) {
  return value === null || (
    typeof value === "string"
    && value.length <= 40
    && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString() === value
  );
}

async function verifyConfigDirectory({ create = false } = {}) {
  if (process.platform === "win32") {
    // Node.js does not expose a reliable native Windows DACL verifier.
    if (create) await mkdir(CONFIG_DIRECTORY, { recursive: true });
    const info = await lstat(CONFIG_DIRECTORY);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("compute_config_directory_type_invalid");
    return;
  }
  if (create) await mkdir(CONFIG_DIRECTORY, { recursive: true, mode: 0o700 });
  const resolved = await realpath(CONFIG_DIRECTORY);
  if (resolved !== path.resolve(CONFIG_DIRECTORY)) throw new Error("compute_config_directory_path_not_canonical");
  const info = await lstat(CONFIG_DIRECTORY);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0) {
    throw new Error("compute_config_directory_security_check_failed");
  }
}

async function syncConfigDirectory() {
  if (process.platform === "win32") return;
  const directory = await open(CONFIG_DIRECTORY, DIRECTORY_FLAGS);
  try { await directory.sync(); } finally { await directory.close(); }
}

function validatePolicy(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("compute_policy_invalid");
  }
  assertAllowedKeys(value, [
    "schemaVersion", "consent", "enabled", "maxGpuPercent", "maxTemperatureC",
    "maxBandwidthMbps", "allowWhileOnBattery", "schedule",
  ], "compute_policy");
  const policy = { ...DEFAULT_POLICY, ...value };
  const integerInRange = (input, min, max) => Number.isInteger(input) && input >= min && input <= max;

  if (policy.schemaVersion !== 1) throw new Error("compute_policy_version_unsupported");
  if (!integerInRange(policy.maxGpuPercent, 0, 100)) throw new Error("maxGpuPercent_must_be_0_to_100");
  if (!integerInRange(policy.maxTemperatureC, 40, 100)) throw new Error("maxTemperatureC_must_be_40_to_100");
  if (!integerInRange(policy.maxBandwidthMbps, 0, 10_000)) throw new Error("maxBandwidthMbps_must_be_0_to_10000");
  if (typeof policy.enabled !== "boolean" || typeof policy.allowWhileOnBattery !== "boolean") {
    throw new Error("compute_policy_boolean_invalid");
  }

  const consent = policy.consent;
  if (!consent || typeof consent !== "object" || Array.isArray(consent)) {
    throw new Error("compute_consent_invalid");
  }
  assertAllowedKeys(consent, ["accepted", "acceptedAt", "revokedAt", "policyVersion"], "compute_consent");
  if (typeof consent.accepted !== "boolean"
    || !isIsoTimestamp(consent.acceptedAt)
    || !isIsoTimestamp(consent.revokedAt)
    || typeof consent.policyVersion !== "string"
    || consent.policyVersion.length < 1
    || consent.policyVersion.length > 32) {
    throw new Error("compute_consent_invalid");
  }
  if (consent.accepted && !consent.acceptedAt) throw new Error("compute_consent_timestamp_required");
  if (!consent.accepted) policy.enabled = false;

  const schedule = policy.schedule;
  if (!schedule || typeof schedule !== "object" || Array.isArray(schedule)) {
    throw new Error("compute_schedule_invalid");
  }
  assertAllowedKeys(schedule, ["timezone", "windows"], "compute_schedule");
  if (typeof schedule.timezone !== "string"
    || schedule.timezone.length < 1
    || schedule.timezone.length > 64
    || !Array.isArray(schedule.windows)
    || schedule.windows.length > 28) {
    throw new Error("compute_schedule_invalid");
  }
  for (const window of schedule.windows) {
    if (!window || typeof window !== "object" || Array.isArray(window)) {
      throw new Error("compute_schedule_window_invalid");
    }
    assertAllowedKeys(window, ["days", "start", "end"], "compute_schedule_window");
    if (!Array.isArray(window.days)
      || window.days.length < 1
      || window.days.length > 7
      || new Set(window.days).size !== window.days.length
      || !window.days.every((day) => integerInRange(day, 0, 6))
      || typeof window.start !== "string"
      || !/^([01]\d|2[0-3]):[0-5]\d$/.test(window.start)
      || typeof window.end !== "string"
      || !/^([01]\d|2[0-3]):[0-5]\d$/.test(window.end)
      || window.start === window.end) {
      throw new Error("compute_schedule_window_invalid");
    }
  }
  return policy;
}

export async function loadPolicy() {
  let handle;
  try {
    handle = await open(CONFIG_PATH, READ_FLAGS);
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("compute_policy_not_regular_file");
    if (info.size > MAX_POLICY_BYTES) throw new Error("compute_policy_too_large");
    if (info.nlink !== 1) throw new Error("compute_policy_hardlink_rejected");
    if (process.platform !== "win32" && info.uid !== process.getuid()) {
      throw new Error("compute_policy_wrong_owner");
    }
    if (process.platform !== "win32" && (info.mode & 0o077) !== 0) {
      throw new Error("compute_policy_permissions_too_open");
    }
    const raw = await handle.readFile({ encoding: "utf8" });
    return validatePolicy(JSON.parse(raw));
  } catch (error) {
    if (error?.code === "ENOENT") return structuredClone(DEFAULT_POLICY);
    if (error instanceof SyntaxError) throw new Error("compute_policy_json_invalid");
    throw error;
  } finally {
    await handle?.close().catch(() => {});
  }
}

export async function savePolicy(input) {
  const policy = validatePolicy(input);
  await verifyConfigDirectory({ create: true });
  if (process.platform !== "win32") await chmod(CONFIG_DIRECTORY, 0o700);
  try {
    const existing = await lstat(CONFIG_PATH);
    if (!existing.isFile() || existing.isSymbolicLink() || existing.nlink !== 1
      || (process.platform !== "win32" && (existing.uid !== process.getuid() || (existing.mode & 0o077) !== 0))) {
      throw new Error("compute_policy_existing_target_security_check_failed");
    }
  } catch (error) { if (error?.code !== "ENOENT") throw error; }

  const temporaryPath = path.join(CONFIG_DIRECTORY, `.node-policy.${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await open(temporaryPath, "wx", 0o600);
    await handle.writeFile(`${JSON.stringify(policy, null, 2)}\n`, { encoding: "utf8" });
    await handle.sync();
    await handle.close();
    handle = null;
    await rename(temporaryPath, CONFIG_PATH);
    if (process.platform !== "win32") {
      await chmod(CONFIG_PATH, 0o600);
      await syncConfigDirectory();
    }
    return policy;
  } finally {
    await handle?.close().catch(() => {});
    await unlink(temporaryPath).catch((error) => {
      if (error?.code !== "ENOENT") throw error;
    });
  }
}

export async function acceptConsent(policyVersion = "axyron-compute-contributor-v1") {
  if (typeof policyVersion !== "string" || policyVersion !== "axyron-compute-contributor-v1") {
    throw new Error("compute_consent_policy_version_unsupported");
  }
  const policy = await loadPolicy();
  policy.consent = {
    ...policy.consent,
    accepted: true,
    acceptedAt: new Date().toISOString(),
    revokedAt: null,
    policyVersion,
  };
  return savePolicy(policy);
}

export async function revokeConsent() {
  const policy = await loadPolicy();
  policy.consent = {
    ...policy.consent,
    accepted: false,
    revokedAt: new Date().toISOString(),
  };
  policy.enabled = false;
  return savePolicy(policy);
}

export async function updateLocalPolicy(changes) {
  if (!changes || typeof changes !== "object" || Array.isArray(changes)) {
    throw new Error("compute_policy_update_invalid");
  }
  assertAllowedKeys(changes, [
    "enabled", "maxGpuPercent", "maxTemperatureC", "maxBandwidthMbps",
    "allowWhileOnBattery", "schedule",
  ], "compute_policy_update");
  const policy = await loadPolicy();
  const updated = validatePolicy({ ...policy, ...changes });
  return savePolicy(updated);
}
