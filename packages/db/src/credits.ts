import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { AppDb } from "./client.ts";
import { creditLedger } from "./schema.ts";

export function getBalance(db: AppDb, userId: string): number {
  const rows = db.select({ amount: creditLedger.amount, type: creditLedger.type }).from(creditLedger).where(eq(creditLedger.userId, userId)).all();
  let bal = 0;
  for (const r of rows) {
    if (["grant_subscription", "grant_purchase", "release", "refund", "adjust_admin"].includes(r.type)) bal += r.amount;
    if (r.type === "reserve") bal -= r.amount;
    // consume settles an existing reserve (no additional available deduction)
  }
  return bal;
}

export function addLedger(db: AppDb, input: {
  userId: string; type: "grant_subscription"|"grant_purchase"|"reserve"|"consume"|"release"|"refund"|"adjust_admin"; source: "subscription"|"purchase"|"admin"|"system"; amount: number; refType?: string; refId?: string; idempotencyKey?: string; meta?: unknown;
}) {
  if (input.amount < 0) throw new Error("amount_must_be_non_negative");
  const now = new Date();
  const id = randomUUID();
  try {
    db.insert(creditLedger).values({ id, userId: input.userId, type: input.type, source: input.source, amount: input.amount, refType: input.refType, refId: input.refId, idempotencyKey: input.idempotencyKey, metaJson: input.meta ? JSON.stringify(input.meta) : undefined, createdAt: now }).run();
  } catch (e: any) {
    if (input.idempotencyKey && String(e?.message || e).includes("UNIQUE")) return { id: null, deduped: true, balance: getBalance(db, input.userId) };
    throw e;
  }
  const balance = getBalance(db, input.userId);
  return { id, deduped: false, balance };
}

export function reserveCredits(db: AppDb, userId: string, amount: number, refId: string) {
  const bal = getBalance(db, userId);
  if (amount <= 0) throw new Error("invalid_amount");
  if (bal < amount) throw new Error("insufficient_credits");
  return addLedger(db, { userId, type: "reserve", source: "system", amount, refType: "gpu_job", refId, idempotencyKey: `reserve:${refId}` });
}

export function consumeReserved(db: AppDb, userId: string, amount: number, refId: string) {
  return addLedger(db, { userId, type: "consume", source: "system", amount, refType: "gpu_job", refId, idempotencyKey: `consume:${refId}` });
}

export function releaseReserved(db: AppDb, userId: string, amount: number, refId: string) {
  return addLedger(db, { userId, type: "release", source: "system", amount, refType: "gpu_job", refId, idempotencyKey: `release:${refId}` });
}
