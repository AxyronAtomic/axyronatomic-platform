import assert from "node:assert/strict";
import test from "node:test";
import {
  getModelEngineCredentialsKey,
  modelEngineByokEnabled,
  modelEngineEnabled,
  modelEngineFreeEnabled,
} from "./model-engine-flags.ts";

function withEnv(values: Record<string, string | undefined>, fn: () => void): void {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(values)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const validKey = Buffer.alloc(32, 11).toString("base64");

test("model engine flags are fail-closed and require the master flag", () => {
  withEnv(
    {
      AXYRON_MODEL_ENGINE_ENABLED: undefined,
      AXYRON_MODEL_ENGINE_BYOK_ENABLED: "true",
      AXYRON_MODEL_ENGINE_FREE_ENABLED: "true",
    },
    () => {
      assert.equal(modelEngineEnabled(), false);
      assert.equal(modelEngineByokEnabled(), false);
      assert.equal(modelEngineFreeEnabled(), false);
    },
  );
  withEnv(
    {
      AXYRON_MODEL_ENGINE_ENABLED: "true",
      AXYRON_MODEL_ENGINE_BYOK_ENABLED: undefined,
      AXYRON_MODEL_ENGINE_FREE_ENABLED: undefined,
    },
    () => {
      assert.equal(modelEngineEnabled(), true);
      assert.equal(modelEngineByokEnabled(), false);
      assert.equal(modelEngineFreeEnabled(), false);
    },
  );
  withEnv(
    {
      AXYRON_MODEL_ENGINE_ENABLED: "yes",
      AXYRON_MODEL_ENGINE_BYOK_ENABLED: "1",
      AXYRON_MODEL_ENGINE_FREE_ENABLED: "true",
    },
    () => {
      assert.equal(modelEngineEnabled(), true);
      assert.equal(modelEngineByokEnabled(), true);
      assert.equal(modelEngineFreeEnabled(), true);
    },
  );
});

test("credential master key requires an independent 32-byte Base64 value", () => {
  withEnv({ MODEL_ENGINE_CREDENTIALS_KEY: undefined, MODEL_ENGINE_CREDENTIALS_KEY_VERSION: undefined }, () => {
    assert.throws(() => getModelEngineCredentialsKey(), /key_not_configured/);
  });
  withEnv({ MODEL_ENGINE_CREDENTIALS_KEY: "not-a-valid-key", MODEL_ENGINE_CREDENTIALS_KEY_VERSION: undefined }, () => {
    assert.throws(() => getModelEngineCredentialsKey(), /key_invalid/);
  });
  withEnv({ MODEL_ENGINE_CREDENTIALS_KEY: Buffer.alloc(16, 1).toString("base64"), MODEL_ENGINE_CREDENTIALS_KEY_VERSION: undefined }, () => {
    assert.throws(() => getModelEngineCredentialsKey(), /key_invalid/);
  });
  withEnv({ MODEL_ENGINE_CREDENTIALS_KEY: validKey, MODEL_ENGINE_CREDENTIALS_KEY_VERSION: undefined }, () => {
    assert.deepEqual(getModelEngineCredentialsKey(), { masterKeyBase64: validKey, keyVersion: "v1" });
  });
  withEnv({ MODEL_ENGINE_CREDENTIALS_KEY: validKey, MODEL_ENGINE_CREDENTIALS_KEY_VERSION: "v2" }, () => {
    assert.equal(getModelEngineCredentialsKey().keyVersion, "v2");
  });
  withEnv({ MODEL_ENGINE_CREDENTIALS_KEY: validKey, MODEL_ENGINE_CREDENTIALS_KEY_VERSION: "bad version" }, () => {
    assert.throws(() => getModelEngineCredentialsKey(), /key_invalid/);
  });
});

test("credential master key never falls back to session or JWT secrets", () => {
  withEnv(
    {
      MODEL_ENGINE_CREDENTIALS_KEY: undefined,
      MODEL_ENGINE_CREDENTIALS_KEY_VERSION: undefined,
      SESSION_SECRET: validKey,
      JWT_SECRET: validKey,
    },
    () => {
      assert.throws(() => getModelEngineCredentialsKey(), /key_not_configured/);
    },
  );
});
