/**
 * Reconciles QvaPay invoices whose createInvoice response was lost: the provider
 * may have created a payable invoice while our row still has provider_invoice_id
 * NULL. Pure orchestration lives here so it can be tested without the provider.
 */
export interface QvaPayOrphan {
  id: string;
  createdAt: Date;
  providerStatus: string | null;
}

export interface QvaPayRemoteInvoice {
  transaction_uuid?: string;
  status?: string;
  amount?: number;
}

export interface ReconcileQvaPayDeps {
  listOrphans(input: { olderThan: Date; limit: number }): Promise<QvaPayOrphan[]>;
  lookupByRemoteId(remoteId: string): Promise<QvaPayRemoteInvoice | null>;
  apply(event: { providerInvoiceId: string; remoteId: string; status: "pending" | "paid" | "cancelled"; amount?: unknown }): Promise<{ status: number; body: Record<string, unknown> }>;
  cancel(invoiceId: string): Promise<void>;
  now?: () => Date;
  /** Age before an invoice is considered orphaned (default 15 min). */
  orphanAgeMs?: number;
  /** Age after which a provider-confirmed-missing invoice is canceled (default 24 h). */
  cancelAfterMs?: number;
  limit?: number;
}

export interface ReconcileQvaPaySummary {
  scanned: number; found: number; applied: number; canceled: number; ignored: number; errors: number;
}

function normalizeStatus(raw: unknown): "pending" | "paid" | "cancelled" | null {
  const s = String(raw ?? "").trim().toLowerCase();
  if (["paid", "completed", "success", "succeeded"].includes(s)) return "paid";
  if (["cancelled", "canceled", "expired", "failed"].includes(s)) return "cancelled";
  if (["pending", "waiting", "processing", "created"].includes(s)) return "pending";
  return null;
}

export async function reconcileQvaPayOrphans(deps: ReconcileQvaPayDeps): Promise<ReconcileQvaPaySummary> {
  const now = (deps.now ?? (() => new Date()))();
  const orphanAgeMs = deps.orphanAgeMs ?? 15 * 60_000;
  const cancelAfterMs = deps.cancelAfterMs ?? 24 * 60 * 60_000;
  const summary: ReconcileQvaPaySummary = { scanned: 0, found: 0, applied: 0, canceled: 0, ignored: 0, errors: 0 };

  const orphans = await deps.listOrphans({ olderThan: new Date(now.getTime() - orphanAgeMs), limit: deps.limit ?? 100 });
  summary.scanned = orphans.length;

  for (const orphan of orphans) {
    try {
      const remote = await deps.lookupByRemoteId(orphan.id);
      if (!remote?.transaction_uuid) {
        if (now.getTime() - orphan.createdAt.getTime() >= cancelAfterMs) {
          await deps.cancel(orphan.id);
          summary.canceled += 1;
        } else {
          summary.ignored += 1;
        }
        continue;
      }
      summary.found += 1;
      const status = normalizeStatus(remote.status);
      if (!status) { summary.errors += 1; continue; }
      const result = await deps.apply({
        providerInvoiceId: String(remote.transaction_uuid),
        remoteId: orphan.id,
        status,
        amount: remote.amount,
      });
      if (result.status >= 200 && result.status < 300) summary.applied += 1;
      else summary.errors += 1;
    } catch {
      summary.errors += 1;
    }
  }
  return summary;
}
