import { createDb, migrateSchema, users } from "../packages/db/src/index.ts";
import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
const path = process.env.DATABASE_PATH || "/tmp/opencode/axyron-dev.sqlite";
const { db, sqlite } = createDb(path);
migrateSchema(sqlite);
const email = (process.env.ADMIN_EMAIL || "admin@axyronatomic.local").toLowerCase();
const existing = db.select().from(users).all().find(u=>u.email===email);
if (!existing) {
  const now = new Date();
  db.insert(users).values({ id: randomUUID(), email, passwordHash: bcrypt.hashSync(process.env.ADMIN_PASSWORD || "ChangeMe123!", 11), role: "admin", status: "active", emailVerifiedAt: now, termsAcceptedAt: now, createdAt: now, updatedAt: now }).run();
  console.log("seeded", email);
} else console.log("exists", email);
sqlite.close();
