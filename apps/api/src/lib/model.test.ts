import test from "node:test";
import assert from "node:assert/strict";
import { validateAuthorizedModelConfig } from "./model.ts";

const digest = "5d61c0875c453a5baeec76ceca8accdc4bc1983e1d52fee50f357f2c626f6578";
const base = {
  ref: "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE",
  revision: "a".repeat(40),
  format: "pytorch-native-checkpoint",
  runtime: "atomic-native-checkpoint",
  sha256: digest,
  contextLength: 131072,
  maxTokens: 256,
};

test("production model configuration requires a pinned HF revision and exact checkpoint digest", () => {
  assert.equal(validateAuthorizedModelConfig({ ...base, revision: "main" }, true), "immutable_model_revision_required");
  assert.equal(validateAuthorizedModelConfig({ ...base, sha256: undefined }, true), "authorized_model_sha256_required");
  assert.equal(validateAuthorizedModelConfig(base, true), null);
  assert.equal(validateAuthorizedModelConfig({ ...base, sha256: "a".repeat(64) }, true), "unauthorized_model_checkpoint_sha256");
});

test("development may use main only with the exact selected checkpoint digest", () => {
  assert.equal(validateAuthorizedModelConfig({ ...base, revision: "main" }, false), null);
  assert.equal(validateAuthorizedModelConfig({ ...base, revision: "main", sha256: undefined }, false), "unauthorized_model_checkpoint_sha256");
});
