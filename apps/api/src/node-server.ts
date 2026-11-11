import { serve } from "@hono/node-server";
import { app } from "./app.ts";
import { initState, closeState } from "./lib/state.ts";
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
  const server = serve({ fetch: app.fetch, port });
  console.log(`AXYRON ATOMIC API listening on http://localhost:${port}`);

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`api_shutdown_started signal=${signal}`);
    server.close(() => {
      void closeState().then(() => {
        console.log("api_shutdown_complete");
        process.exit(0);
      }).catch((error) => {
        console.error("api_shutdown_failed", error);
        process.exit(1);
      });
    });
  };
  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((e) => {
  console.error("api_start_failed", e);
  void closeState().finally(() => process.exit(1));
});
