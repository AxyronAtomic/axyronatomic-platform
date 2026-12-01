import { state } from "./state.ts";
import { ledgerApi } from "@axyron/db";
export function isPg() { return state.mode === "postgres"; }
export function pg() { return state.pg as import("pg").Pool; }
export async function sql(text: string, params: any[] = []) { return pg().query(text, params); }
export function ledger() { return ledgerApi(isPg() ? pg() : state.db); }
function retryablePgTransactionError(error: unknown): boolean {
  const code = String((error as { code?: unknown })?.code ?? "");
  return code === "40001" || code === "40P01";
}

/**
 * Execute a database-only transaction with bounded retry for PostgreSQL
 * serialization failures and deadlocks. Callers must not perform external side
 * effects inside the callback because a retry reruns the callback.
 */
export async function tx<T>(
  fn: (c: import("pg").PoolClient) => Promise<T>,
  opts: { maxRetries?: number } = {},
): Promise<T> {
  const maxRetries = Math.min(3, Math.max(0, Number(opts.maxRetries ?? 2)));
  for (let attempt = 0; ; attempt++) {
    const client = await pg().connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      if (!retryablePgTransactionError(error) || attempt >= maxRetries) throw error;
      const delayMs = Math.min(250, 25 * (2 ** attempt)) + Math.floor(Math.random() * 25);
      await new Promise(resolve => setTimeout(resolve, delayMs));
    } finally {
      client.release();
    }
  }
}
