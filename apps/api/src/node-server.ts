import { serve } from "@hono/node-server";
import { app } from "./app.ts";
import { initState } from "./lib/state.ts";

const port = Number(process.env.PORT || 8787);

async function main() {
  await initState();
  serve({ fetch: app.fetch, port });
  console.log(`AXYRON ATOMIC API listening on http://localhost:${port}`);
}

main().catch((e) => {
  console.error("api_start_failed", e);
  process.exit(1);
});
