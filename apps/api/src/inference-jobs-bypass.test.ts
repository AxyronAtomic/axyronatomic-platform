import test from "node:test";
import assert from "node:assert/strict";
import { createAndSubmitInference } from "./lib/inference-jobs.ts";

test("createAndSubmitInference is fail-closed and not a submission path", async () => {
  const r = await createAndSubmitInference({} as any, { userId: "u", conversationId: "c", prompt: "x" });
  assert.equal(r.ok, false);
  assert.equal(r.status, 403);
  assert.equal(r.body.error, "inference_submit_not_wired");
  assert.equal(r.body.inference, "not_started");
  assert.match(String(r.body.reason), /bypasses_atomic_layers/);
});
