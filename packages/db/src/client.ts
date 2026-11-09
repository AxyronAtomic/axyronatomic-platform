import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "./schema.ts";
import fs from "node:fs";
import path from "node:path";

export type AppDb = ReturnType<typeof drizzle<typeof schema>>;
export type DbHandle = { db: AppDb; sqlite: Database.Database; dbPath: string };

export function createDb(dbPath = process.env.DATABASE_PATH || "/tmp/opencode/axyron-dev.sqlite"): DbHandle {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const sqlite = new Database(dbPath);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 5000");
  const db = drizzle(sqlite, { schema });
  // Dev/SQLite convenience for transactional helpers; PostgreSQL adapter must provide equivalent transaction semantics.
  (db as any)._sqlite = sqlite;
  (db as any)._dbPath = dbPath;
  return { db, sqlite, dbPath };
}

export function getSqlite(db: AppDb): Database.Database | null {
  return (db as any)._sqlite ?? (db as any).sqlite ?? null;
}


export type DbMode = "sqlite" | "postgres";

export function resolveDbMode(): DbMode {
  const explicit = (process.env.DB_DRIVER || "").toLowerCase();
  if (explicit === "postgres" || explicit === "postgresql") return "postgres";
  if (explicit === "sqlite") return "sqlite";
  const url = process.env.DATABASE_URL || "";
  if (/^postgres(ql)?:\/\//i.test(url)) return "postgres";
  return "sqlite";
}
