/**
 * AXYRON AI Model Engine feature gates.
 *
 * Every new Model Engine execution surface is fail-closed: nothing is enabled
 * unless the master flag is on, and BYOK/Free additionally require their own
 * flag. Credential storage never falls back to SESSION_SECRET or JWT_SECRET;
 * the master key must be supplied explicitly through MODEL_ENGINE_CREDENTIALS_KEY.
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
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32 || key.toString("base64") !== encoded) {
    throw new Error("model_engine_credentials_key_invalid");
  }
  const keyVersion = (process.env.MODEL_ENGINE_CREDENTIALS_KEY_VERSION ?? "v1").trim() || "v1";
  if (!KEY_VERSION_PATTERN.test(keyVersion)) throw new Error("model_engine_credentials_key_invalid");
  return { masterKeyBase64: encoded, keyVersion };
}
