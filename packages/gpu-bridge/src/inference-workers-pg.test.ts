import test from "node:test";
import assert from "node:assert/strict";
import { claimInferenceJobPg } from "./persistence/inference-workers.ts";

test("PostgreSQL inference claim persists and returns a fresh execution fence", async () => {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const claimToken = "claim-token-123";
  const pool = {
    async query(sql: string, values: unknown[] = []) {
      calls.push({ sql, values });
      return {
        rowCount: 1,
        rows: [{
          id: "job-1",
          user_id: "user-1",
          request_json: JSON.stringify({
            req: {
              modelRef: "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE",
              modelRevision: "immutable-revision",
              modelSha256: "a".repeat(64),
              prompt: "hello",
              maxTokens: 128,
              temperature: 0.2,
            },
          }),
          reserved_credits: 10,
          worker_claim_token: claimToken,
        }],
      };
    },
  } as any;

  const claimed = await claimInferenceJobPg(pool, "worker-1");

  assert.equal(claimed?.claimToken, claimToken);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /worker_claim_token=\$2/);
  assert.equal(calls[0].values.length, 2);
  assert.equal(calls[0].values[0], "worker-1");
  assert.equal(typeof calls[0].values[1], "string");
  assert.ok((calls[0].values[1] as string).length > 20);
});

test("PostgreSQL inference claim returns no job without issuing a second query", async () => {
  let calls = 0;
  const pool = {
    async query() {
      calls += 1;
      return { rowCount: 0, rows: [] };
    },
  } as any;

  const claimed = await claimInferenceJobPg(pool, "worker-1");
  assert.equal(claimed, null);
  assert.equal(calls, 1);
});
