import { serve } from "@hono/node-server";
import { app } from "./app.ts";
import { initState } from "./lib/state.ts";
import {
  assertProductionPersistenceConfiguration,
  assertProductionPersistenceRuntime,
  assertProductionSecrets,
} from "./lib/production-config.ts";

const port = Number(process.env.PORT || 8787);

async function main() {
  // Fail closed before database initialization: do not create local SQLite
  // files or start serving when production secrets/persistence are unsafe.
  assertProductionPersistenceConfiguration(process.env);
  await assertProductionSecrets(process.env);
  const runtime = await initState();
  assertProductionPersistenceRuntime(process.env, runtime);
  serve({ fetch: app.fetch, port });
  console.log(`AXYRON ATOMIC API listening on http://localhost:${port}`);
}

main().catch((e) => {
  console.error("api_start_failed", e);
  process.exit(1);
});
