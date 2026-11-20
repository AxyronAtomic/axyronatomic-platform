import pg from "pg";

export type Pg = pg.Pool | pg.PoolClient;
export async function tx<T>(pool: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const r = await fn(c);
    await c.query("COMMIT");
    return r;
  } catch (e) {
    try { await c.query("ROLLBACK"); } catch {}
    throw e;
  } finally {
    c.release();
  }
}
export function q<T extends pg.QueryResultRow = any>(db: Pg, sql: string, params: any[] = []) { return db.query<T>(sql, params); }
