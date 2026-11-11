import type {
  AuditLogRepository,
  CoreStateRepository,
  EngineRunRepository,
  EventRepository,
  EvaluationRepository,
  EvolutionRepository,
  MemoryRepository,
  PolicyDecisionRepository,
  RecoveryRepository,
  ResearchRepository,
} from "./repositories.ts";

/**
 * Repositories in one unit of work share one transaction/connection.
 * Do not retain this object or its repositories after the callback resolves.
 */
export interface AeeUnitOfWork {
  readonly coreState: CoreStateRepository;
  readonly runs: EngineRunRepository;
  readonly events: EventRepository;
  readonly policyDecisions: PolicyDecisionRepository;
  readonly audit: AuditLogRepository;
  readonly memory: MemoryRepository;
  readonly research: ResearchRepository;
  readonly evaluations: EvaluationRepository;
  readonly evolution: EvolutionRepository;
  readonly recovery: RecoveryRepository;
}

export interface AeeUnitOfWorkOptions {
  isolation?: "default" | "serializable";
}

export interface AeeUnitOfWorkFactory {
  /**
   * Resolving commits. Throwing rejects and rolls back all writes.
   * External side effects must never run inside this callback.
   */
  withTransaction<T>(
    work: (uow: AeeUnitOfWork) => Promise<T>,
    options?: AeeUnitOfWorkOptions,
  ): Promise<T>;
}
