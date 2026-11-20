/** Persistence adapter boundary for portable runtimes. SQLite dev is implemented; PostgreSQL adapter requires authorized env/service and real validation. */
export type DbDriver = "sqlite" | "postgres";
export interface DbCapabilities { driver: DbDriver; transactions: boolean; distributedIdempotencyValidated: boolean; migrationsVersioned: boolean }
export interface DbMigration { id: string; sql: string }
export interface DbAdapter {
  capabilities: DbCapabilities;
  migrate(migrations: DbMigration[]): Promise<void>;
  close(): Promise<void> | void;
  /** Execute fn in a transaction. PostgreSQL adapter must provide real ACID tx and concurrency primitives where used. */
  transaction<T>(fn: (tx: unknown) => Promise<T> | T): Promise<T>;
}
