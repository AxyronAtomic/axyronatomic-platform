import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { closeState, initState, state } from "./state.ts";
import {
  markModelEngineQuotaOutcomeUnknown,
  releaseModelEngineQuota,
  reserveModelEngineQuota,
  settleModelEngineQuota,
} from "./model-engine-quotas.ts";

test("SQLite quota reservations enforce global and user limits with idempotent settlement", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "axyron-model-engine-quota-"));
  process.env.DB_DRIVER = "sqlite";
  delete process.env.DATABASE_URL;
  process.env.DATABASE_PATH = path.join(directory, "test.sqlite");
  await initState();
  try {
    const now = Date.now();
    state.sqlite.prepare(
      "INSERT INTO users(id,email,password_hash,terms_accepted_at,created_at,updated_at) VALUES(?,?,?,?,?,?)",
    ).run("quota-user-a", "quota-a@example.test", "test-hash", now, now, now);
    state.sqlite.prepare(
      "INSERT INTO users(id,email,password_hash,terms_accepted_at,created_at,updated_at) VALUES(?,?,?,?,?,?)",
    ).run("quota-user-b", "quota-b@example.test", "test-hash", now, now, now);
    const limits = { requests: 2, inputTokens: 100, outputTokens: 100 };
    const first = await reserveModelEngineQuota({
      userId: "quota-user-a", providerId: "openrouter", modelId: "provider/model:free",
      idempotencyKey: "request-key-0001", inputTokens: 30, outputTokens: 40,
      global: limits, user: limits,
    });
    assert.equal(first.status, "reserved");
    const replay = await reserveModelEngineQuota({
      userId: "quota-user-a", providerId: "openrouter", modelId: "provider/model:free",
      idempotencyKey: "request-key-0001", inputTokens: 30, outputTokens: 40,
      global: limits, user: limits,
    });
    assert.equal(replay.id, first.id);
    assert.equal(replay.idempotentReplay, true);
    await assert.rejects(() => reserveModelEngineQuota({
      userId: "quota-user-a", providerId: "openrouter", modelId: "provider/model:free",
      idempotencyKey: "request-key-0001", inputTokens: 31, outputTokens: 40,
      global: limits, user: limits,
    }), /different_request/);

    const second = await reserveModelEngineQuota({
      userId: "quota-user-a", providerId: "openrouter", modelId: "provider/model:free",
      idempotencyKey: "request-key-0002", inputTokens: 70, outputTokens: 60,
      global: limits, user: limits,
    });
    assert.equal(second.status, "reserved");
    await assert.rejects(() => reserveModelEngineQuota({
      userId: "quota-user-b", providerId: "openrouter", modelId: "provider/model:free",
      idempotencyKey: "request-key-0003", inputTokens: 1, outputTokens: 1,
      global: limits, user: limits,
    }), /free_quota_exceeded/);

    assert.equal(await settleModelEngineQuota(first.id, "quota-user-a", { inputTokens: 20, outputTokens: 30 }), "settled");
    assert.equal(await settleModelEngineQuota(first.id, "quota-user-a", { inputTokens: 20, outputTokens: 30 }), "settled");
    assert.equal(await releaseModelEngineQuota(second.id, "quota-user-a"), "released");

    const third = await reserveModelEngineQuota({
      userId: "quota-user-b", providerId: "openrouter", modelId: "provider/model:free",
      idempotencyKey: "request-key-0004", inputTokens: 1, outputTokens: 1,
      global: limits, user: limits,
    });
    assert.equal(third.status, "reserved");
    assert.equal(await markModelEngineQuotaOutcomeUnknown(third.id, "quota-user-b"), "outcome_unknown");
    await assert.rejects(() => releaseModelEngineQuota(third.id, "quota-user-b"), /already_final/);

    const buckets = state.sqlite.prepare(
      "SELECT scope_type,used_requests,reserved_requests,used_input_tokens,reserved_input_tokens,used_output_tokens,reserved_output_tokens FROM model_engine_quota_buckets WHERE provider_id='openrouter' ORDER BY scope_type",
    ).all() as any[];
    assert.equal(buckets.length, 3);
    const global = buckets.find((row) => row.scope_type === "global");
    assert.equal(global.used_requests, 1);
    assert.equal(global.reserved_requests, 1);
    assert.equal(global.used_input_tokens, 20);
    assert.equal(global.reserved_input_tokens, 1);
    assert.equal(global.used_output_tokens, 30);
    assert.equal(global.reserved_output_tokens, 1);
  } finally {
    await closeState();
    rmSync(directory, { recursive: true, force: true });
  }
});
