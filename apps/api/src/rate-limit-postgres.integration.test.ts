import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { Hono } from "hono";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (databaseUrl) {
  process.env.DATABASE_URL = databaseUrl;
  process.env.DB_DRIVER = "postgres";
  process.env.APP_ENV = "test";
}

const { initState, state } = await import("./lib/state.ts");
const { rateLimit } = await import("./middleware/rate-limit.ts");
const { closeDbRuntime } = await import("@axyron/db");

test("PostgreSQL rate limit is shared across independent API app instances", { skip: !databaseUrl }, async () => {
  await initState();
  const bucket = `pg-cross-instance-${randomUUID()}`;
  const identity = "synthetic-test-client";
  const key = createHash("sha256").update(`${bucket}:${identity}`).digest("hex");
  const limiter = rateLimit({ bucket, limit: 2, windowMs: 60_000, key: () => identity });
  const appA = new Hono().get("/", limiter, (c) => c.json({ ok: true, instance: "a" }));
  const appB = new Hono().get("/", limiter, (c) => c.json({ ok: true, instance: "b" }));

  try {
    assert.equal((await appA.request("/")).status, 200);
    assert.equal((await appB.request("/")).status, 200);
    const blocked = await appA.request("/");
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get("retry-after") !== null, true);
    const row = await state.pg.query("SELECT request_count FROM rate_limit_buckets WHERE bucket_key=$1", [key]);
    assert.equal(Number(row.rows[0]?.request_count), 3);
  } finally {
    await state.pg.query("DELETE FROM rate_limit_buckets WHERE bucket_key=$1", [key]).catch(() => {});
    await closeDbRuntime();
  }
});

test("PostgreSQL rate-limit window never moves backwards on out-of-order timestamps", { skip: !databaseUrl }, async () => {
  await initState();
  const bucket = `pg-out-of-order-${randomUUID()}`;
  const identity = "synthetic-out-of-order-client";
  const key = createHash("sha256").update(`${bucket}:${identity}`).digest("hex");
  const limiter = rateLimit({ bucket, limit: 5, windowMs: 60_000, key: () => identity });
  const app = new Hono().get("/", limiter, (c) => c.json({ ok: true }));
  const originalNow = Date.now;
  try {
    Date.now = () => 60_001;
    assert.equal((await app.request("/")).status, 200);
    Date.now = () => 59_999;
    assert.equal((await app.request("/")).status, 200);
    let row = await state.pg.query("SELECT window_start,request_count FROM rate_limit_buckets WHERE bucket_key=$1", [key]);
    assert.equal(new Date(row.rows[0].window_start).getTime(), 60_000);
    assert.equal(Number(row.rows[0].request_count), 1);
    Date.now = () => 60_002;
    assert.equal((await app.request("/")).status, 200);
    row = await state.pg.query("SELECT window_start,request_count FROM rate_limit_buckets WHERE bucket_key=$1", [key]);
    assert.equal(new Date(row.rows[0].window_start).getTime(), 60_000);
    assert.equal(Number(row.rows[0].request_count), 2);
  } finally {
    Date.now = originalNow;
    await state.pg.query("DELETE FROM rate_limit_buckets WHERE bucket_key=$1", [key]).catch(() => {});
    await closeDbRuntime();
  }
});
