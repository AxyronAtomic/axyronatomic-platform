import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { AppDb } from "./client.ts";
import { creditLedger, gpuJobs } from "./schema.ts";

export type LedgerType = "grant_subscription" | "grant_purchase" | "reserve" | "consume" | "release" | "refund" | "adjust_admin";
export type LedgerSource = "subscription" | "purchase" | "admin" | "system";

export function getBalance(db: AppDb, userId: string): number {
  const rows = db.select({ amount: creditLedger.amount, type: creditLedger.type }).from(creditLedger).where(eq(creditLedger.userId, userId)).all();
  let bal = 0;
  for (const r of rows) {
    if (["grant_subscription", "grant_purchase", "release", "refund", "adjust_admin"].includes(r.type)) bal += r.amount;
    if (r.type === "reserve") bal -= r.amount;
  }
  return bal;
}

export function addLedger(db: AppDb, input: { userId: string; type: LedgerType; source: LedgerSource; amount: number; refType?: string; refId?: string; idempotencyKey?: string; meta?: unknown; }) {
  if (!Number.isInteger(input.amount) || input.amount < 0) throw new Error("amount_must_be_non_negative_integer");
  const now = new Date();
  const id = randomUUID();
  try {
    db.insert(creditLedger).values({ id, userId: input.userId, type: input.type, source: input.source, amount: input.amount, refType: input.refType, refId: input.refId, idempotencyKey: input.idempotencyKey, metaJson: input.meta ? JSON.stringify(input.meta) : undefined, createdAt: now }).run();
  } catch (e: any) {
    if (input.idempotencyKey && /UNIQUE|constraint/i.test(String(e?.message || e))) return { id: null, deduped: true, balance: getBalance(db, input.userId) };
    throw e;
  }
  return { id, deduped: false, balance: getBalance(db, input.userId) };
}

export function reserveCredits(db: AppDb, userId: string, amount: number, refId: string) {
  if (!Number.isInteger(amount) || amount <= 0) throw new Error("invalid_amount");
  const bal = getBalance(db, userId);
  if (bal < amount) throw new Error("insufficient_credits");
  const out = addLedger(db, { userId, type: "reserve", source: "system", amount, refType: "gpu_job", refId, idempotencyKey: `reserve:${refId}` });
  if (out.balance < 0) throw new Error("negative_balance_guard");
  return out;
}

export function settleInference(db: AppDb, userId: string, jobId: string, consumed: number, reserved: number) {
  const c = Math.max(0, Math.min(Math.trunc(consumed), Math.trunc(reserved)));
  const release = Math.max(0, Math.trunc(reserved) - c);
  if (c > 0) addLedger(db, { userId, type: "consume", source: "system", amount: c, refType: "gpu_job", refId: jobId, idempotencyKey: `consume:${jobId}` });
  if (release > 0) addLedger(db, { userId, type: "release", source: "system", amount: release, refType: "gpu_job", refId: jobId, idempotencyKey: `release:${jobId}` });
  const now = new Date();
  db.update(gpuJobs).set({ consumedCredits: c, status: "succeeded", updatedAt: now }).where(eq(gpuJobs.id, jobId)).run();
  return { consumed: c, released: release, balance: getBalance(db, userId) };
}

export function releaseInference(db: AppDb, userId: string, jobId: string, reserved: number, status: "failed" | "canceled", error?: string) {
  const amt = Math.max(0, Math.trunc(reserved));
  if (amt > 0) addLedger(db, { userId, type: "release", source: "system", amount: amt, refType: "gpu_job", refId: jobId, idempotencyKey: `release:${jobId}` });
  db.update(gpuJobs).set({ status, error, updatedAt: new Date(), consumedCredits: 0 }).where(eq(gpuJobs.id, jobId)).run();
  return { released: amt, balance: getBalance(db, userId) };
}

export const consumeReserved = (db: AppDb, userId: string, amount: number, refId: string) => settleInference(db, userId, refId, amount, amount);
export const releaseReserved = (db: AppDb, userId: string, amount: number, refId: string) => releaseInference(db, userId, refId, amount, "failed");
