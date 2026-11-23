import test from "node:test";
import assert from "node:assert/strict";
import { validateInferenceResultIdentity } from "./inference-result-identity.ts";

const request = { req: { modelRef: "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE", modelSha256: "a".repeat(64) } };

test("accepts a result without identity metadata for legacy providers", () => {
  assert.deepEqual(validateInferenceResultIdentity(request, { text: "ok" }), { ok: true });
});

test("accepts matching runtime model identity", () => {
  assert.deepEqual(validateInferenceResultIdentity(request, {
    text: "ok", model_ref: request.req.modelRef, model_sha256: request.req.modelSha256,
  }), { ok: true });
});

test("rejects a different model ref before credit settlement", () => {
  assert.deepEqual(validateInferenceResultIdentity(request, {
    text: "wrong", modelRef: "other-model",
  }), { ok: false, error: "result_model_ref_mismatch" });
});

test("rejects a different model digest before credit settlement", () => {
  assert.deepEqual(validateInferenceResultIdentity(request, {
    text: "wrong", modelSha256: "b".repeat(64),
  }), { ok: false, error: "result_model_sha256_mismatch" });
});
