import test from "node:test";
import assert from "node:assert/strict";
import { assertGeneratedModelIdentity, assertVerifiedRuntimeModel } from "./model-identity.ts";

const verified = {
  ref: "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE",
  revision: "revision-123",
  sha256: "a".repeat(64),
};

test("accepts generation metadata matching the verified runtime model", () => {
  assert.doesNotThrow(() => assertGeneratedModelIdentity(verified, {
    model_ref: verified.ref,
    revision: verified.revision,
    model_sha256: verified.sha256,
  }));
});

test("allows omitted generation metadata to be filled from verified runtime identity", () => {
  assert.doesNotThrow(() => assertGeneratedModelIdentity(verified, {}));
});

test("rejects generation metadata for a different model reference", () => {
  assert.throws(() => assertGeneratedModelIdentity(verified, { model_ref: "untrusted/model" }), /runtime_result_model_ref_mismatch/);
});

test("rejects generation metadata for a different model digest", () => {
  assert.throws(() => assertGeneratedModelIdentity(verified, { model_sha256: "b".repeat(64) }), /runtime_result_model_sha256_mismatch/);
});

test("rejects generation metadata for a different model revision", () => {
  assert.throws(() => assertGeneratedModelIdentity(verified, { revision: "revision-999" }), /runtime_result_model_revision_mismatch/);
});

test("accepts only a complete immutable runtime identity matching the authorized job", () => {
  assert.doesNotThrow(() => assertVerifiedRuntimeModel({
    modelRef: verified.ref,
    modelRevision: verified.revision,
    modelSha256: verified.sha256,
  }, verified));
});

test("rejects a runtime without a complete immutable identity", () => {
  assert.throws(() => assertVerifiedRuntimeModel({
    modelRef: verified.ref,
    modelRevision: verified.revision,
    modelSha256: verified.sha256,
  }, { ref: verified.ref, revision: verified.revision }), /runtime_model_identity_incomplete/);
});

test("rejects a job without a complete authorized model identity", () => {
  assert.throws(() => assertVerifiedRuntimeModel({}, verified), /inference_job_model_identity_incomplete/);
});

test("rejects an otherwise complete runtime identity with the wrong digest", () => {
  assert.throws(() => assertVerifiedRuntimeModel({
    modelRef: verified.ref,
    modelRevision: verified.revision,
    modelSha256: verified.sha256,
  }, { ...verified, sha256: "b".repeat(64) }), /runtime_model_sha256_mismatch/);
});
