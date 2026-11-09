import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "./schema.ts";
import fs from "node:fs";
import path from "node:path";

export type AppDb = ReturnType<typeof drizzle<typeof schema>>;

export function createDb(dbPath = process.env.DATABASE_PATH || "/tmp/opencode/axyron-dev.sqlite") {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const sqlite = new Database(dbPath);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  return { db: drizzle(sqlite, { schema }), sqlite, dbPath };
}
