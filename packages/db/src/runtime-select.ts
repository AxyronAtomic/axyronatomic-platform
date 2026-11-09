import type pg from "pg";
import { getBalance, addLedger, reserveCredits, settleInference, releaseInference } from "./ledger.ts";
import { getBalancePg, addLedgerPg, reserveCreditsPg, settleInferencePg, releaseInferencePg } from "./ledger-pg.ts";

export function isPgDb(db: any): db is pg.Pool { return !!db && typeof db?.query === "function" && typeof db?.connect === "function" && !db?._sqlite; }
export function requirePg(db: any): pg.Pool { if (!isPgDb(db)) throw new Error("postgres_pool_required"); return db; }
export function ledgerApi(db: any) {
  if (isPgDb(db)) return {
    getBalance: (userId: string) => getBalancePg(db, userId),
    addLedger: (input: any) => addLedgerPg(db, input),
    reserveCredits: (userId: string, amount: number, refId: string) => reserveCreditsPg(db, userId, amount, refId),
    settleInference: (userId: string, jobId: string, consumed: number, reserved: number, opts?: any) => settleInferencePg(db, userId, jobId, consumed, reserved, opts),
    releaseInference: (userId: string, jobId: string, reserved: number, status: any, error?: string) => releaseInferencePg(db, userId, jobId, reserved, status, error),
  };
  return {
    getBalance: async (userId: string) => getBalance(db, userId),
    addLedger: async (input: any) => addLedger(db, input),
    reserveCredits: async (userId: string, amount: number, refId: string) => reserveCredits(db, userId, amount, refId),
    settleInference: async (userId: string, jobId: string, consumed: number, reserved: number, opts?: any) => settleInference(db, userId, jobId, consumed, reserved, opts),
    releaseInference: async (userId: string, jobId: string, reserved: number, status: any, error?: string) => releaseInference(db, userId, jobId, reserved, status, error),
  };
}
