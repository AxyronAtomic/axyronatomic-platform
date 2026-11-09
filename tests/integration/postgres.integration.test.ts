import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

// Guarded integration test: runs only against an explicitly provided isolated PostgreSQL database.
// Never uses production DB. Requires `pg` available in the environment and TEST_DATABASE_URL set.
const url = process.env.TEST_DATABASE_URL || process.env.AXYRON_TEST_DATABASE_URL || "";
const enabled = !!url && /^postgres(ql)?:\/\//i.test(url);

test("postgres integration (guarded): connection + transactional idempotency smoke", { skip: !enabled && "set TEST_DATABASE_URL to isolated postgres" }, async (t) => {
  let pg: any;
  try { pg = await import("pg"); } catch { t.skip("pg module not installed; guarded postgres validation requires pg in environment"); return; }
  const pool = new pg.Pool({ connectionString: url, max: 2, connectionTimeoutMillis: 5000 });
  try {
    await pool.query("CREATE TABLE IF NOT EXISTS axyron_pg_smoke (k text primary key, v int not null)");
    await pool.query("DELETE FROM axyron_pg_smoke WHERE k LIKE 'smoke:%'");
    const k = `smoke:${randomUUID()}`;
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("INSERT INTO axyron_pg_smoke(k,v) VALUES($1,$2)", [k, 1]);
      await c.query("COMMIT");
    } finally { c.release(); }
    const r = await pool.query("SELECT v FROM axyron_pg_smoke WHERE k=$1", [k]);
    assert.equal(r.rows[0]?.v, 1);
    await pool.query("INSERT INTO axyron_pg_smoke(k,v) VALUES($1,$2) ON CONFLICT (k) DO NOTHING", [k, 1]);
    const r2 = await pool.query("SELECT count(*)::int AS n FROM axyron_pg_smoke WHERE k=$1", [k]);
    assert.equal(r2.rows[0]?.n, 1);
  } finally {
    await pool.end();
  }
});
