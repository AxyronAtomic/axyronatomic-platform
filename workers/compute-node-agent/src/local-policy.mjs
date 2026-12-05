import os from "node:os";
import path from "node:path";
import { mkdir, readFile, rename, chmod, writeFile } from "node:fs/promises";

const CONFIG_DIRECTORY = process.env.AXYRON_COMPUTE_CONFIG_DIR?.trim()
  || (process.platform === "win32"
    ? path.join(process.env.LOCALAPPDATA || os.homedir(), "Axyron", "Compute")
    : path.join(os.homedir(), ".config", "axyron-compute"));
export const CONFIG_PATH = path.join(CONFIG_DIRECTORY, "node-policy.json");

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

function validatePolicy(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("compute_policy_invalid");
  }
  const policy = { ...DEFAULT_POLICY, ...value };
  const integerInRange = (input, min, max) => Number.isInteger(input) && input >= min && input <= max;
  if (!integerInRange(policy.maxGpuPercent, 0, 100)) throw new Error("maxGpuPercent_must_be_0_to_100");
  if (!integerInRange(policy.maxTemperatureC, 40, 100)) throw new Error("maxTemperatureC_must_be_40_to_100");
  if (!integerInRange(policy.maxBandwidthMbps, 0, 10_000)) throw new Error("maxBandwidthMbps_must_be_0_to_10000");
  if (typeof policy.enabled !== "boolean" || typeof policy.allowWhileOnBattery !== "boolean") {
    throw new Error("compute_policy_boolean_invalid");
  }
  if (!policy.consent || typeof policy.consent.accepted !== "boolean") {
    throw new Error("compute_consent_invalid");
  }
  if (!policy.consent.accepted) policy.enabled = false;
  if (!policy.schedule || !Array.isArray(policy.schedule.windows)) {
    throw new Error("compute_schedule_invalid");
  }
  return policy;
}

export async function loadPolicy() {
  try {
    const raw = await readFile(CONFIG_PATH, "utf8");
    return validatePolicy(JSON.parse(raw));
  } catch (error) {
    if (error?.code === "ENOENT") return structuredClone(DEFAULT_POLICY);
    throw error;
  }
}

export async function savePolicy(input) {
  const policy = validatePolicy(input);
  await mkdir(CONFIG_DIRECTORY, { recursive: true, mode: 0o700 });
  const temporaryPath = `${CONFIG_PATH}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(policy, null, 2)}\n`, { encoding: "utf8", mode: 0o600, flag: "w" });
  if (process.platform !== "win32") await chmod(temporaryPath, 0o600);
  await rename(temporaryPath, CONFIG_PATH);
  return policy;
}

export async function acceptConsent() {
  const policy = await loadPolicy();
  policy.consent = {
    ...policy.consent,
    accepted: true,
    acceptedAt: new Date().toISOString(),
    revokedAt: null,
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
  const policy = await loadPolicy();
  const updated = validatePolicy({ ...policy, ...changes });
  return savePolicy(updated);
}
