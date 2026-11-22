import test from "node:test";
import assert from "node:assert/strict";
import { validateAuthorizedModelConfig } from "./model.ts";

const base = {
  ref: "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE",
  revision: "a1b2c3d4",
  format: "safetensors",
  runtime: "transformers-custom-code",
  contextLength: 131072,
  maxTokens: 2048,
};

test("production model configuration requires immutable revision and digest", () => {
  assert.equal(validateAuthorizedModelConfig({ ...base, revision: "main" }, true), "immutable_model_revision_required");
  assert.equal(validateAuthorizedModelConfig(base, true), "authorized_model_sha256_required");
  assert.equal(
    validateAuthorizedModelConfig({ ...base, sha256: "a".repeat(64) }, true),
    null,
  );
});

test("development may use main without a digest", () => {
  assert.equal(
    validateAuthorizedModelConfig({ ...base, revision: "main" }, false),
    null,
  );
});
