import { state } from "./state.ts";
import { ledgerApi } from "@axyron/db";
export function isPg() { return state.mode === "postgres"; }
export function pg() { return state.pg as import("pg").Pool; }
export async function sql(text: string, params: any[] = []) { return pg().query(text, params); }
export function ledger() { return ledgerApi(isPg() ? pg() : state.db); }
export async function tx<T>(fn: (c: import("pg").PoolClient) => Promise<T>): Promise<T> {
  const client = await pg().connect();
  try { await client.query("BEGIN"); const r = await fn(client); await client.query("COMMIT"); return r; }
  catch (e) { try { await client.query("ROLLBACK"); } catch {} throw e; }
  finally { client.release(); }
}
