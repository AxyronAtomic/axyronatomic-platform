import { randomUUID, createHash } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { aeeEvents, aeeMemoryItems, auditLog } from "@axyron/db";
import type { AppDb } from "@axyron/db";

export function putMemory(db: AppDb, actorUserId: string, input: { namespace: string; kind: string; key: string; content: unknown; tags?: string[]; parentId?: string; source?: string }) {
  if (!input.namespace || !input.kind || !input.key) throw new Error("memory_fields_required");
  const id = randomUUID(); const now = new Date();
  const payloadJson = JSON.stringify(input.content ?? null);
  const contentHash = createHash("sha256").update(payloadJson).digest("hex");
  const prev = db.select().from(aeeMemoryItems).where(and(eq(aeeMemoryItems.namespace, input.namespace), eq(aeeMemoryItems.kind, input.kind), eq(aeeMemoryItems.key, input.key))).orderBy(desc(aeeMemoryItems.version)).get();
  const version = (prev?.version || 0) + 1;
  db.transaction((tx) => {
    tx.insert(aeeMemoryItems).values({ id, namespace: input.namespace, kind: input.kind, key: input.key, version, parentId: input.parentId || prev?.id, contentHash, payloadJson, tagsJson: JSON.stringify(input.tags || []), source: input.source || "aee.local", createdBy: actorUserId, createdAt: now }).run();
    tx.insert(aeeEvents).values({ id: randomUUID(), kind: "memory.put", severity: "info", actor: actorUserId, entityType: "aee_memory", entityId: id, payloadJson: JSON.stringify({ namespace: input.namespace, kind: input.kind, key: input.key, version, contentHash }), createdAt: now }).run();
    tx.insert(auditLog).values({ id: randomUUID(), actorUserId, action: "aee.memory.put", targetType: "aee_memory", targetId: id, metaJson: JSON.stringify({ namespace: input.namespace, key: input.key, version }), createdAt: now }).run();
  });
  return { id, version, contentHash };
}

export function listMemory(db: AppDb, q: { namespace?: string; kind?: string; key?: string; limit?: number } = {}) {
  const lim = Math.min(Math.max(q.limit || 30, 1), 100);
  let rows = db.select().from(aeeMemoryItems).orderBy(desc(aeeMemoryItems.createdAt)).limit(500).all();
  if (q.namespace) rows = rows.filter(r => r.namespace === q.namespace);
  if (q.kind) rows = rows.filter(r => r.kind === q.kind);
  if (q.key) { const key=q.key; rows = rows.filter(r => r.key.includes(key)); }
  return { items: rows.slice(0, lim), totalFiltered: rows.length, storage: "local_sqlite_dev_no_vector_db", realExternalIndex: false };
}
