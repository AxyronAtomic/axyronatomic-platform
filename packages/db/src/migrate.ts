import { migrateSchema } from "./migrator.ts";
import { createDb } from "./client.ts";

const { sqlite, dbPath } = createDb();
migrateSchema(sqlite);
console.log(`migrated ${dbPath}`);
sqlite.close();
