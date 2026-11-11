import { desc } from "drizzle-orm";
import { trainingCheckpoints, trainingExperiments, trainingJobs, workerSessions } from "@axyron/db";
import type { AppDb } from "@axyron/db";

/** Read-only integration boundary with existing GPU Bridge. No job execution, no worker control, no GPU spend. */
export function inspectGpuBridgeBoundary(db: AppDb) {
  const workers = db.select().from(workerSessions).orderBy(desc(workerSessions.createdAt)).limit(20).all();
  const experiments = db.select().from(trainingExperiments).orderBy(desc(trainingExperiments.createdAt)).limit(20).all();
  const jobs = db.select().from(trainingJobs).orderBy(desc(trainingJobs.createdAt)).limit(20).all();
  const checkpoints = db.select().from(trainingCheckpoints).orderBy(desc(trainingCheckpoints.createdAt)).limit(20).all();
  // The AEE inspection boundary is read-only, but must not expose worker credentials.
  const safeWorkers = workers.map(({ tokenHash: _tokenHash, ...worker }) => worker);
  return {
    ok: true, boundary: "read_only_integration", executesTraining: false, realSessionValidated: false,
    counts: { workers: workers.length, experiments: experiments.length, jobs: jobs.length, checkpoints: checkpoints.length },
    workers: safeWorkers, experiments, jobs, checkpoints,
    note: "AEE inspecciona estado GPU Bridge existente sin duplicar control ni ejecutar entrenamiento real.",
  };
}
