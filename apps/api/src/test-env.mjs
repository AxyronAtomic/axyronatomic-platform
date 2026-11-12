import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

const databasePath = path.join(os.tmpdir(), `axyron-api-test-${randomUUID()}.sqlite`);

process.env.NODE_ENV = "test";
process.env.APP_ENV = "test";
process.env.EXPOSE_DEV_AUTH_TOKENS ??= "true";
process.env.ALLOW_PAID_GPU_EXECUTION ??= "false";

const ownsDatabasePath = !process.env.DATABASE_URL && !process.env.DATABASE_PATH;
if (ownsDatabasePath) {
  process.env.DATABASE_PATH = databasePath;
}

process.on("exit", () => {
  if (!ownsDatabasePath) return;
  try { fs.unlinkSync(databasePath); } catch {}
});
