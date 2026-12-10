import assert from "node:assert/strict";
import test from "node:test";
import {
  getModelEngineCredentialsKey,
  getModelEngineCredentialsKeyForVersion,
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
      MODEL_ENGINE_CREDENTIALS_KEYS: undefined,
      SESSION_SECRET: validKey,
      JWT_SECRET: validKey,
    },
    () => {
      assert.throws(() => getModelEngineCredentialsKey(), /key_not_configured/);
      // MEDIO-1: historical lookups never fall back either.
      assert.throws(
        () => getModelEngineCredentialsKeyForVersion("v1"),
        /model_engine_credentials_key_not_configured/,
      );
    },
  );
});

const keyV1 = Buffer.alloc(32, 41).toString("base64");
const keyV2 = Buffer.alloc(32, 42).toString("base64");

test("credential keyring resolves the active and historical versions", () => {
  withEnv(
    {
      MODEL_ENGINE_CREDENTIALS_KEY: keyV2,
      MODEL_ENGINE_CREDENTIALS_KEY_VERSION: "v2",
      MODEL_ENGINE_CREDENTIALS_KEYS: JSON.stringify({ v1: keyV1, v2: keyV2 }),
    },
    () => {
      assert.deepEqual(getModelEngineCredentialsKey(), { masterKeyBase64: keyV2, keyVersion: "v2" });
      // Active version resolves through the active env key.
      assert.deepEqual(getModelEngineCredentialsKeyForVersion("v2"), {
        masterKeyBase64: keyV2,
        keyVersion: "v2",
      });
      // Historical version resolves through the keyring.
      assert.deepEqual(getModelEngineCredentialsKeyForVersion("v1"), {
        masterKeyBase64: keyV1,
        keyVersion: "v1",
      });
    },
  );

  // The active key always wins for the active version, even if the keyring
  // repeats that version with different material.
  withEnv(
    {
      MODEL_ENGINE_CREDENTIALS_KEY: keyV2,
      MODEL_ENGINE_CREDENTIALS_KEY_VERSION: "v2",
      MODEL_ENGINE_CREDENTIALS_KEYS: JSON.stringify({ v1: keyV1, v2: keyV1 }),
    },
    () => {
      assert.deepEqual(getModelEngineCredentialsKeyForVersion("v2"), {
        masterKeyBase64: keyV2,
        keyVersion: "v2",
      });
    },
  );

  // Without a keyring the active version still resolves.
  withEnv(
    {
      MODEL_ENGINE_CREDENTIALS_KEY: validKey,
      MODEL_ENGINE_CREDENTIALS_KEY_VERSION: "v3",
      MODEL_ENGINE_CREDENTIALS_KEYS: undefined,
    },
    () => {
      assert.deepEqual(getModelEngineCredentialsKeyForVersion("v3"), {
        masterKeyBase64: validKey,
        keyVersion: "v3",
      });
    },
  );
});

test("an unknown key version fails closed without leaking material", () => {
  withEnv(
    {
      MODEL_ENGINE_CREDENTIALS_KEY: keyV2,
      MODEL_ENGINE_CREDENTIALS_KEY_VERSION: "v2",
      MODEL_ENGINE_CREDENTIALS_KEYS: JSON.stringify({ v1: keyV1 }),
    },
    () => {
      assert.throws(
        () => getModelEngineCredentialsKeyForVersion("v9"),
        (error: unknown) => {
          assert.equal((error as Error).message, "model_engine_credentials_key_version_unavailable");
          assert.equal((error as Error).message.includes(keyV1), false);
          assert.equal((error as Error).message.includes(keyV2), false);
          return true;
        },
      );
      // Malformed version identifiers are treated as unavailable, not as input.
      for (const version of ["", "bad version", "v".repeat(33)]) {
        assert.throws(
          () => getModelEngineCredentialsKeyForVersion(version),
          /model_engine_credentials_key_version_unavailable/,
        );
      }
    },
  );
});

test("a malformed credential keyring fails closed", () => {
  const cases: Array<[string, unknown]> = [
    ["invalid json", "{not-json"],
    ["array payload", JSON.stringify([keyV1])],
    ["null payload", "null"],
    ["short key", JSON.stringify({ v1: Buffer.alloc(31, 1).toString("base64") })],
    ["non-string key", JSON.stringify({ v1: 1234 })],
    ["invalid version name", JSON.stringify({ "bad version": keyV1 })],
  ];
  for (const [label, keyring] of cases) {
    withEnv(
      {
        MODEL_ENGINE_CREDENTIALS_KEY: keyV2,
        MODEL_ENGINE_CREDENTIALS_KEY_VERSION: "v2",
        MODEL_ENGINE_CREDENTIALS_KEYS: String(keyring),
      },
      () => {
        assert.throws(
          () => getModelEngineCredentialsKeyForVersion("v1"),
          (error: unknown) => {
            assert.equal(
              (error as Error).message,
              "model_engine_credentials_keys_invalid",
              `case ${label} must fail with the stable code`,
            );
            assert.equal((error as Error).message.includes(keyV1), false, `case ${label} leaked a key`);
            return true;
          },
        );
      },
    );
  }
});
