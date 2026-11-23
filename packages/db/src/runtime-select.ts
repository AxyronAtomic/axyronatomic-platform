import type pg from "pg";
import { getBalance, addLedger, reserveCredits, settleInference, releaseInference } from "./ledger.ts";
import {
  getPostgresBalance,
  addPostgresLedger,
  reservePostgresCredits,
  settlePostgresInference,
  releasePostgresInference,
} from "./postgres-ledger.ts";

export function isPgDb(db: any): db is pg.Pool {
  return !!db && typeof db?.query === "function" && typeof db?.connect === "function" && !db?._sqlite;
}

/**
 * Single runtime ledger adapter. PostgreSQL always goes through postgres-ledger.ts:
 * users-row locking, guarded reservation lifecycle and job settlement are the same
 * code paths exercised by the PostgreSQL integration tests.
 */
export function ledgerApi(db: any) {
  if (isPgDb(db)) return {
    getBalance: (userId: string) => getPostgresBalance(db, userId),
    addLedger: (input: any) => addPostgresLedger(db, input),
    reserveCredits: (userId: string, amount: number, refId: string) => reservePostgresCredits(db, userId, amount, refId),
    settleInference: (userId: string, jobId: string, consumed: number, reserved: number, opts?: { result?: unknown; providerStatus?: string; expectedWorkerClaim?: { workerSessionId: string; claimToken: string } }) =>
      settlePostgresInference(db, userId, jobId, consumed, reserved, opts),
    releaseInference: (userId: string, jobId: string, reserved: number, status: "failed" | "canceled", error?: string, expectedWorkerClaim?: { workerSessionId: string; claimToken: string }) =>
      releasePostgresInference(db, userId, jobId, reserved, status, error, expectedWorkerClaim),
  };
  return {
    getBalance: async (userId: string) => getBalance(db, userId),
    addLedger: async (input: any) => addLedger(db, input),
    reserveCredits: async (userId: string, amount: number, refId: string) => reserveCredits(db, userId, amount, refId),
    settleInference: async (userId: string, jobId: string, consumed: number, reserved: number, opts?: { result?: unknown; providerStatus?: string; expectedWorkerClaim?: { workerSessionId: string; claimToken: string } }) =>
      settleInference(db, userId, jobId, consumed, reserved, opts),
    releaseInference: async (userId: string, jobId: string, reserved: number, status: "failed" | "canceled", error?: string, expectedWorkerClaim?: { workerSessionId: string; claimToken: string }) =>
      releaseInference(db, userId, jobId, reserved, status, error, expectedWorkerClaim),
  };
}
