import { createDb, migrateSchema } from "@axyron/db";

const path = process.env.DATABASE_PATH || "/tmp/opencode/axyron-dev.sqlite";
export const state = createDb(path);
migrateSchema(state.sqlite);
