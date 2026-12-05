import assert from "node:assert/strict";
import test from "node:test";
import { decryptProviderCredentialSecret, encryptProviderCredentialSecret } from "./model-engine-credentials.ts";
const key = Buffer.alloc(32, 7).toString("base64");
const context = { userId: "user-1", credentialId: "credential-1", providerId: "openrouter" };
test("provider credentials round-trip with AES-256-GCM", () => {
  const encrypted = encryptProviderCredentialSecret("sk-provider-secret", context, key, "v1");
  assert.notEqual(encrypted.ciphertext, "sk-provider-secret");
  assert.equal(decryptProviderCredentialSecret(encrypted, context, key), "sk-provider-secret");
});
test("provider credential ciphertext is bound to its owner and provider", () => {
  const encrypted = encryptProviderCredentialSecret("sk-provider-secret", context, key);
  assert.throws(() => decryptProviderCredentialSecret(encrypted, { ...context, userId: "other-user" }, key), /decryption_failed/);
  assert.throws(() => decryptProviderCredentialSecret(encrypted, { ...context, providerId: "other-provider" }, key), /decryption_failed/);
});
test("provider credential ciphertext rejects tampering and invalid master keys", () => {
  const encrypted = encryptProviderCredentialSecret("sk-provider-secret", context, key);
  assert.throws(() => decryptProviderCredentialSecret({ ...encrypted, ciphertext: Buffer.from("tampered").toString("base64") }, context, key), /decryption_failed/);
  assert.throws(() => encryptProviderCredentialSecret("secret", context, "bad-key"), /key_invalid/);
  assert.throws(() => encryptProviderCredentialSecret("secret", context, undefined), /key_not_configured/);
});
test("provider credential encryption validates context and plaintext size", () => {
  assert.throws(() => encryptProviderCredentialSecret("", context, key), /secret_invalid/);
  assert.throws(() => encryptProviderCredentialSecret("secret", { ...context, userId: "" }, key), /context_invalid/);
});
