/**
 * AXYRON AI Model Engine feature gates.
 *
 * Every new Model Engine execution surface is fail-closed: nothing is enabled
 * unless the master flag is on, and BYOK/Free additionally require their own
 * flag. Credential storage never falls back to SESSION_SECRET or JWT_SECRET;
 * the master key must be supplied explicitly through MODEL_ENGINE_CREDENTIALS_KEY.
 *
 * Key rotation: `MODEL_ENGINE_CREDENTIALS_KEY` + `MODEL_ENGINE_CREDENTIALS_KEY_VERSION`
 * remain the active (write) key. Optionally `MODEL_ENGINE_CREDENTIALS_KEYS` holds a
 * JSON object of historical keys keyed by version (`{"v1":"<base64 32B>", ...}`)
 * so rows written with an older version stay decryptable after the active key
 * changes. Bulk re-encryption of existing rows is NOT implemented yet: rows keep
 * their original key version until a dedicated rotation job performs the
 * re-encrypt. There is no fallback to SESSION_SECRET or JWT_SECRET.
 */
function truthy(value: string | undefined): boolean {
  return /^(1|true|yes)$/i.test(String(value ?? "").trim());
}

export function modelEngineEnabled(): boolean {
  return truthy(process.env.AXYRON_MODEL_ENGINE_ENABLED);
}

/** BYOK credential submission/use requires the master flag and its own flag. */
export function modelEngineByokEnabled(): boolean {
  return modelEngineEnabled() && truthy(process.env.AXYRON_MODEL_ENGINE_BYOK_ENABLED);
}

/** Shared free-tier execution requires the master flag and its own flag. */
export function modelEngineFreeEnabled(): boolean {
  return modelEngineEnabled() && truthy(process.env.AXYRON_MODEL_ENGINE_FREE_ENABLED);
}

const KEY_VERSION_PATTERN = /^[A-Za-z0-9._-]{1,32}$/;
const KEYRING_ENV = "MODEL_ENGINE_CREDENTIALS_KEYS";

/** Canonical Base64 of exactly 32 bytes, or `null` when the value is not one. */
function canonicalMasterKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const encoded = value.trim();
  if (!encoded) return null;
  const key = Buffer.from(encoded, "base64");
  return key.length === 32 && key.toString("base64") === encoded ? encoded : null;
}

/** Active key version from the environment; validated, never key material. */
function configuredKeyVersion(): string {
  const keyVersion = (process.env.MODEL_ENGINE_CREDENTIALS_KEY_VERSION ?? "v1").trim() || "v1";
  if (!KEY_VERSION_PATTERN.test(keyVersion)) throw new Error("model_engine_credentials_key_invalid");
  return keyVersion;
}

/**
 * Parse `MODEL_ENGINE_CREDENTIALS_KEYS` into a version -> canonical Base64 key
 * map. Missing/empty means "no historical keys". Every entry is validated when
 * the ring is loaded; any malformed entry fails closed with
 * `model_engine_credentials_keys_invalid` (no key material in the message).
 */
function loadModelEngineCredentialsKeyring(): Map<string, string> {
  const keyring = new Map<string, string>();
  const raw = (process.env[KEYRING_ENV] ?? "").trim();
  if (!raw) return keyring;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("model_engine_credentials_keys_invalid");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("model_engine_credentials_keys_invalid");
  }
  for (const [version, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!KEY_VERSION_PATTERN.test(version)) throw new Error("model_engine_credentials_keys_invalid");
    const encoded = canonicalMasterKey(value);
    if (!encoded) throw new Error("model_engine_credentials_keys_invalid");
    keyring.set(version, encoded);
  }
  return keyring;
}

/**
 * Decode and validate the Model Engine credential master key.
 *
 * Returns the canonical Base64 form (exactly 32 bytes) and the configured key
 * version. Errors are stable and carry no key material:
 * - `model_engine_credentials_key_not_configured`
 * - `model_engine_credentials_key_invalid`
 */
export function getModelEngineCredentialsKey(): { masterKeyBase64: string; keyVersion: string } {
  const encoded = (process.env.MODEL_ENGINE_CREDENTIALS_KEY ?? "").trim();
  if (!encoded) throw new Error("model_engine_credentials_key_not_configured");
  const masterKeyBase64 = canonicalMasterKey(encoded);
  if (!masterKeyBase64) throw new Error("model_engine_credentials_key_invalid");
  return { masterKeyBase64, keyVersion: configuredKeyVersion() };
}

/**
 * Resolve the master key for a specific credential key version, so rows written
 * with an older key remain decryptable after rotation.
 *
 * - the active version resolves to the active key (`MODEL_ENGINE_CREDENTIALS_KEY`);
 * - any other version must be present in `MODEL_ENGINE_CREDENTIALS_KEYS`;
 * - otherwise throws the stable, material-free
 *   `model_engine_credentials_key_version_unavailable` (fail closed).
 *
 * The keyring is validated on every call; a malformed ring throws
 * `model_engine_credentials_keys_invalid` regardless of the requested version.
 */
export function getModelEngineCredentialsKeyForVersion(version: string): {
  masterKeyBase64: string;
  keyVersion: string;
} {
  const requested = typeof version === "string" ? version.trim() : "";
  if (!KEY_VERSION_PATTERN.test(requested)) {
    throw new Error("model_engine_credentials_key_version_unavailable");
  }
  const keyring = loadModelEngineCredentialsKeyring();
  if (requested === configuredKeyVersion()) return getModelEngineCredentialsKey();
  const historical = keyring.get(requested);
  if (historical) return { masterKeyBase64: historical, keyVersion: requested };
  throw new Error("model_engine_credentials_key_version_unavailable");
}
