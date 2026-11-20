import {
  createDb,
  createSqliteAeeOrchestrationStore,
  createSqliteAeeWorkerQueue,
} from "@axyron/db";
import { AeeOrchestrator } from "./orchestrator.ts";
import { createWorkerTaskHandlers } from "./worker-handlers.ts";
import { AeeWorkerOrganization } from "../workers/organization.ts";
import { createAeeEngineInvoker } from "../workers/engine-adapter.ts";

async function main() {
  const file = process.argv[2];
  const objectiveId = process.argv[3];
  if (!file || !objectiveId) throw new Error("missing_arguments");
  const created = createDb(file);
  created.sqlite.pragma("busy_timeout = 10000");
  created.sqlite.pragma("journal_mode = WAL");
  const queue = createSqliteAeeWorkerQueue(created.sqlite);
  const store = createSqliteAeeOrchestrationStore(created.sqlite);
  const organization = new AeeWorkerOrganization({
    invoker: createAeeEngineInvoker({ db: created.db, actorId: "admin-int" }),
  });
  const orchestrator = new AeeOrchestrator({
    store,
    queue,
    handlers: createWorkerTaskHandlers(organization),
    maxParallel: 2,
  });
  await orchestrator.installWorkerCatalog();
  const result = await orchestrator.runObjective({
    objectiveId,
    actorId: "admin-int",
    maxCycles: 20,
  });
  process.stdout.write(JSON.stringify({
    status: result.objective.status,
    stoppedBy: result.stoppedBy,
    cyclesRun: result.cyclesRun,
  }));
  created.sqlite.close();
}

main().catch((error) => {
  process.stderr.write(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
