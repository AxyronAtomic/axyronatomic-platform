import test from "node:test";
import assert from "node:assert/strict";
import { EnvironmentSecretProvider, SecretManager, redactSecrets, type SecretProvider } from "./secrets.ts";

test("environment provider returns a versioned value and omits missing secrets", async () => {
  const provider = new EnvironmentSecretProvider({ API_TOKEN: "hidden" });
  assert.deepEqual(await provider.get("API_TOKEN"), { value: "hidden", version: "environment" });
  assert.equal(await provider.get("NOT_SET"), undefined);
});

test("secret manager validates names and enforces required values", async () => {
  const manager = new SecretManager(new EnvironmentSecretProvider({ DATABASE_PASSWORD: "pw" }));
  assert.equal((await manager.require("DATABASE_PASSWORD")).value, "pw");
  await assert.rejects(manager.require("MISSING_PASSWORD"), /required_secret_missing/);
  await assert.rejects(manager.require("bad-name"), /invalid_secret_name/);
});

test("secret manager accepts cloud-provider implementations and version metadata", async () => {
  const provider: SecretProvider = { get: async name => name === "PAYMENT_KEY" ? { value: "rotated", version: "v2" } : undefined };
  assert.deepEqual(await new SecretManager(provider).require("PAYMENT_KEY"), { value: "rotated", version: "v2" });
});

test("redaction replaces every exact occurrence", () => {
  assert.equal(redactSecrets("key=abc; retry abc", ["abc"]), "key=[REDACTED]; retry [REDACTED]");
});
