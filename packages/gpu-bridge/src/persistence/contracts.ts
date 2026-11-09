export interface TransactionalStore { runInTransaction<T>(fn: () => Promise<T> | T): Promise<T>; }
export interface GpuBridgeRepository {
  getWorkerSession(id: string): Promise<any | null>;
  getActiveJobAuthorization(workerSessionId: string, jobId: string): Promise<any | null>;
  updateJobStatus(jobId: string, status: string, patch?: Record<string, unknown>): Promise<void>;
}
export interface PostgresReadiness { adapter: "postgres"; schemaSeparated: boolean; migrationsVersioned: boolean; transactions: "required"; distributedIdempotency: "required"; validatedAgainstRealPostgres: boolean }
export const POSTGRES_READINESS_TEMPLATE: PostgresReadiness = { adapter: "postgres", schemaSeparated: true, migrationsVersioned: false, transactions: "required", distributedIdempotency: "required", validatedAgainstRealPostgres: false };
