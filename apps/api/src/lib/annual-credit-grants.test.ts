import test from "node:test";
import assert from "node:assert/strict";
import { grantDueAnnualCredits } from "./annual-credit-grants.ts";

test("annual credit candidate query selects the ordering column used with DISTINCT", async () => {
  let statement = "";
  const pool = {
    async query(sql: string) {
      statement = sql;
      return { rows: [] };
    },
  } as never;

  const result = await grantDueAnnualCredits(pool, Date.UTC(2026, 11, 5), 25);

  assert.deepEqual(result, { scanned: 0, granted: 0, deduped: 0, skipped: 0 });
  assert.match(statement, /SELECT DISTINCT s\.id,s\.user_id,s\.current_period_end/);
  assert.match(statement, /ORDER BY s\.current_period_end ASC,s\.id ASC/);
  assert.ok(statement.includes("LEAST(11, GREATEST(0, FLOOR("));
  assert.ok(statement.includes(")))::int"));
  assert.ok(statement.includes("31536000000::bigint"));
});
