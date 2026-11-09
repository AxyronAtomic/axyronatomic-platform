import { Hono } from "hono";
import { eq, desc } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { getBalance, invoices, plans } from "@axyron/db";
import { state } from "../lib/state.ts";
import { requireAuth, type Authed } from "../middleware/auth.ts";

export const billing = new Hono<Authed>();
billing.use("*", requireAuth);

billing.get("/plans", (c) => c.json({ ok: true, plans: state.db.select().from(plans).all(), note: "Prices are admin-configurable placeholders; verify before production." }));

billing.get("/credits", (c) => {
  const userId = c.get("user").id;
  return c.json({ ok: true, balance: getBalance(state.db, userId) });
});

billing.get("/invoices", (c) => {
  const userId = c.get("user").id;
  const rows = state.db.select().from(invoices).where(eq(invoices.userId, userId)).orderBy(desc(invoices.createdAt)).all();
  return c.json({ ok: true, invoices: rows });
});

billing.post("/credits/purchase-intent", async (c) => {
  const userId = c.get("user").id;
  const id = randomUUID();
  state.db.insert(invoices).values({ id, userId, kind: "credits", amountCents: 0, currency: "USD", status: "pending", provider: "qvapay", idempotencyKey: `intent:${id}`, metaJson: JSON.stringify({ note: "QvaPay invoice creation pending official integration; no real payment." }), createdAt: new Date() }).run();
  return c.json({ ok: true, invoiceId: id, status: "pending_integration", message: "QvaPay test-mode integration pending. No credits are granted by browser redirect." }, 202);
});
