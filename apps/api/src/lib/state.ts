import { createDb, migrateSchema } from "@axyron/db";
const path = process.env.DATABASE_URL?.replace(/^file:/, "") || "./data/dev.sqlite";
export const state = createDb(path);
migrateSchema(state.sqlite);
export function getDb() { return state.db; }
