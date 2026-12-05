import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export interface ProviderCredentialCiphertext {
  ciphertext: string;
  nonce: string;
  authTag: string;
  keyVersion: string;
}
export interface ProviderCredentialContext {
  userId: string;
  credentialId: string;
  providerId: string;
}
function assertContext(context: ProviderCredentialContext): void {
  for (const value of [context.userId, context.credentialId, context.providerId]) {
    if (typeof value !== "string" || !value.trim() || value.length > 200 || value.includes("\0")) {
      throw new Error("model_engine_credential_context_invalid");
    }
  }
}
function decodeMasterKey(encoded: string | undefined): Buffer {
  if (!encoded) throw new Error("model_engine_credentials_key_not_configured");
  const value = encoded.trim();
  const key = Buffer.from(value, "base64");
  if (key.length !== 32 || key.toString("base64") !== value) throw new Error("model_engine_credentials_key_invalid");
  return key;
}
function aad(context: ProviderCredentialContext, keyVersion: string): Buffer {
  assertContext(context);
  if (!/^[A-Za-z0-9._-]{1,32}$/.test(keyVersion)) throw new Error("model_engine_credential_key_version_invalid");
  return Buffer.from([context.userId, context.credentialId, context.providerId, keyVersion].join("\0"), "utf8");
}
/** Encrypts a provider API key with AES-256-GCM and identity-bound additional data. */
export function encryptProviderCredentialSecret(
  plaintext: string, context: ProviderCredentialContext, masterKeyBase64: string | undefined, keyVersion = "v1",
): ProviderCredentialCiphertext {
  if (typeof plaintext !== "string" || plaintext.length < 1 || plaintext.length > 8192) {
    throw new Error("model_engine_credential_secret_invalid");
  }
  const key = decodeMasterKey(masterKeyBase64);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
  cipher.setAAD(aad(context, keyVersion));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return { ciphertext: ciphertext.toString("base64"), nonce: nonce.toString("base64"), authTag: cipher.getAuthTag().toString("base64"), keyVersion };
}
/** Decrypts only when the same user, credential, provider and key version are supplied. */
export function decryptProviderCredentialSecret(
  encrypted: ProviderCredentialCiphertext, context: ProviderCredentialContext, masterKeyBase64: string | undefined,
): string {
  const key = decodeMasterKey(masterKeyBase64);
  const nonce = Buffer.from(encrypted.nonce, "base64");
  const ciphertext = Buffer.from(encrypted.ciphertext, "base64");
  const authTag = Buffer.from(encrypted.authTag, "base64");
  if (nonce.length !== 12 || authTag.length !== 16 || !ciphertext.length) throw new Error("model_engine_credential_ciphertext_invalid");
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
    decipher.setAAD(aad(context, encrypted.keyVersion));
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw new Error("model_engine_credential_decryption_failed");
  }
}
