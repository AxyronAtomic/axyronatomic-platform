import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { createDb, migrateSchema, users } from "@axyron/db";
import { createSqliteGovernanceStore } from "@axyron/db";
import type { GovernanceStore } from "@axyron/aee-contracts";

export interface GovernanceHarness {
  db: ReturnType<typeof createDb>["db"];
  sqlite: ReturnType<typeof createDb>["sqlite"];
  store: GovernanceStore;
  now: () => Date;
  advance: (ms: number) => void;
  addUser: (id?: string, role?: "admin" | "user") => string;
  close: () => void;
}

export function createGovernanceHarness(): GovernanceHarness {
  const path = `/tmp/axyron-governance-${randomUUID()}.sqlite`;
  try { fs.unlinkSync(path); } catch {}
  const { db, sqlite } = createDb(path);
  migrateSchema(sqlite);
  let current = new Date("2026-01-01T00:00:00.000Z");
  const now = () => current;
  const addUser = (id: string = randomUUID(), role: "admin" | "user" = "admin") => {
    const at = new Date("2026-01-01T00:00:00.000Z");
    db.insert(users).values({
      id,
      email: `${id}@test.local`,
      passwordHash: "x",
      role,
      status: "active",
      termsAcceptedAt: at,
      createdAt: at,
      updatedAt: at,
    }).run();
    return id;
  };
  return {
    db,
    sqlite,
    store: createSqliteGovernanceStore(sqlite),
    now,
    advance: (ms) => { current = new Date(current.getTime() + ms); },
    addUser,
    close: () => {
      try { sqlite.close(); } catch {}
      try { fs.unlinkSync(path); } catch {}
    },
  };
}
