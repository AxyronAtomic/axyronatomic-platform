import test from "node:test";
import assert from "node:assert/strict";
import { reconcileQvaPayOrphans, type QvaPayOrphan } from "./qvapay-reconcile.ts";

const now = new Date("2026-11-27T12:00:00Z");

test("reconcile applies a found remote invoice to its local order", async () => {
  const applied: any[] = [];
  const summary = await reconcileQvaPayOrphans({
    now: () => now,
    listOrphans: async () => [{ id: "inv-1", createdAt: new Date(now.getTime() - 20 * 60_000), providerStatus: "provider_error_ambiguous" }],
    lookupByRemoteId: async () => ({ transaction_uuid: "tx-1", status: "paid", amount: 5 }),
    apply: async (event) => { applied.push(event); return { status: 200, body: { ok: true } }; },
    cancel: async () => { throw new Error("must_not_cancel"); },
  });
  assert.deepEqual(summary, { scanned: 1, found: 1, applied: 1, canceled: 0, ignored: 0, errors: 0 });
  assert.deepEqual(applied[0], { providerInvoiceId: "tx-1", remoteId: "inv-1", status: "paid", amount: 5 });
});

test("reconcile keeps a young missing invoice and cancels an old one", async () => {
  const canceled: string[] = [];
  const orphans: QvaPayOrphan[] = [
    { id: "young", createdAt: new Date(now.getTime() - 20 * 60_000), providerStatus: null },
    { id: "old", createdAt: new Date(now.getTime() - 25 * 60 * 60_000), providerStatus: null },
  ];
  const summary = await reconcileQvaPayOrphans({
    now: () => now,
    listOrphans: async () => orphans,
    lookupByRemoteId: async () => null,
    apply: async () => { throw new Error("must_not_apply"); },
    cancel: async (id) => { canceled.push(id); },
  });
  assert.equal(summary.ignored, 1);
  assert.equal(summary.canceled, 1);
  assert.deepEqual(canceled, ["old"]);
});

test("reconcile counts lookup failures without stopping the batch", async () => {
  const summary = await reconcileQvaPayOrphans({
    now: () => now,
    listOrphans: async () => [{ id: "inv-x", createdAt: now, providerStatus: null }],
    lookupByRemoteId: async () => { throw new Error("provider down"); },
    apply: async () => ({ status: 200, body: {} }),
    cancel: async () => {},
  });
  assert.equal(summary.errors, 1);
  assert.equal(summary.applied, 0);
});
