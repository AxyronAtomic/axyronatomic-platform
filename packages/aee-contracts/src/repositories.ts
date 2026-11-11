/**
 * Driver-neutral AEE persistence contracts.
 *
 * All methods are asynchronous so SQLite and PostgreSQL adapters expose the
 * same service boundary. Implementations return detached domain values only.
 */

export type AeeCoreMode = "disabled" | "advisory" | "guarded";
export type AeeCoreStatus = "idle" | "coordinating" | "blocked" | "degraded";
export type AeeRunStatus =
  | "planned"
  | "blocked"
  | "approval_required"
  | "simulated_local"
  | "completed_local"
  | "failed";
export type AeeEventSeverity = "info" | "warn" | "error";
export type AeePolicyResult = "allow" | "block" | "approval_required";

/** Opaque keyset cursor; adapters own its encoding and validation. */
export interface AeePageQuery {
  limit?: number;
  cursor?: string;
}

export interface AeePage<T> {
  items: T[];
  nextCursor: string | null;
}

export interface CoreStateRecord {
  id: string;
  mode: AeeCoreMode;
  status: AeeCoreStatus;
  version: string;
  policyProfile: string;
  lastDecisionAt: Date | null;
  meta: Record<string, unknown> | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CoreStateRepository {
  get(id: string): Promise<CoreStateRecord | null>;
  initializeIfAbsent(record: CoreStateRecord): Promise<CoreStateRecord>;
  updateGuarded(input: {
    id: string;
    expectedUpdatedAt?: Date;
    patch: Pick<
      CoreStateRecord,
      "mode" | "status" | "policyProfile" | "lastDecisionAt" | "meta" | "updatedAt"
    >;
  }): Promise<CoreStateRecord>;
}

export interface EngineRunRecord {
  id: string;
  engine: string;
  action: string;
  status: AeeRunStatus;
  requestedBy: string | null;
  input: Record<string, unknown> | null;
  output: Record<string, unknown> | null;
  error: string | null;
  policyResult: string | null;
  linkedGpuBridgeJobId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface EngineRunRepository {
  append(record: EngineRunRecord): Promise<void>;
  get(id: string): Promise<EngineRunRecord | null>;
  list(query?: AeePageQuery & {
    engine?: string;
    status?: AeeRunStatus;
  }): Promise<AeePage<EngineRunRecord>>;
}

export interface AeeEventRecord {
  id: string;
  kind: string;
  severity: AeeEventSeverity;
  actor: string | null;
  entityType: string | null;
  entityId: string | null;
  payload: Record<string, unknown> | null;
  createdAt: Date;
}

export interface EventRepository {
  append(record: AeeEventRecord): Promise<void>;
  list(query?: AeePageQuery & {
    entityType?: string;
    entityId?: string;
    kind?: string;
  }): Promise<AeePage<AeeEventRecord>>;
}

export interface PolicyDecisionRecord {
  id: string;
  subjectType: string;
  subjectId: string;
  gate: string;
  result: AeePolicyResult;
  reason: string;
  immutable: boolean;
  meta: Record<string, unknown> | null;
  createdAt: Date;
}

export interface PolicyDecisionRepository {
  append(record: PolicyDecisionRecord): Promise<void>;
  list(query?: AeePageQuery & {
    subjectType?: string;
    subjectId?: string;
    gate?: string;
  }): Promise<AeePage<PolicyDecisionRecord>>;
}

/** Append-only audit evidence; it never grants permission to execute an action. */
export interface AuditLogRecord {
  id: string;
  actorUserId: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  meta: Record<string, unknown> | null;
  createdAt: Date;
}

export interface AuditLogRepository {
  append(record: AuditLogRecord): Promise<void>;
}

export interface MemoryRecord {
  id: string;
  namespace: string;
  kind: string;
  key: string;
  version: number;
  parentId: string | null;
  contentHash: string;
  payload: unknown;
  tags: string[];
  source: string | null;
  createdBy: string | null;
  createdAt: Date;
}

export interface MemoryRepository {
  createNextVersion(
    input: Omit<MemoryRecord, "version"> & {
      expectedPreviousVersion?: number | null;
    },
  ): Promise<MemoryRecord>;
  getCurrent(query: {
    namespace: string;
    kind: string;
    key: string;
  }): Promise<MemoryRecord | null>;
  getVersion(query: {
    namespace: string;
    kind: string;
    key: string;
    version: number;
  }): Promise<MemoryRecord | null>;
  list(query?: AeePageQuery & {
    namespace?: string;
    kind?: string;
    keyPrefix?: string;
  }): Promise<AeePage<MemoryRecord>>;
}

export interface ResearchRecord {
  id: string;
  sourceType: string;
  title: string;
  uri: string | null;
  status: string;
  summary: string | null;
  payload: Record<string, unknown> | null;
  governance: Record<string, unknown> | null;
  createdBy: string | null;
  createdAt: Date;
}

export interface ResearchRepository {
  /** Append-only: revisions are represented by additional records. */
  append(record: ResearchRecord): Promise<void>;
  get(id: string): Promise<ResearchRecord | null>;
  list(query?: AeePageQuery & {
    sourceType?: string;
    status?: string;
  }): Promise<AeePage<ResearchRecord>>;
}

export interface EvaluationRecord {
  id: string;
  subjectType: string;
  subjectId: string;
  suite: string;
  status: string;
  score: number | null;
  verdict: string;
  metrics: Record<string, unknown> | null;
  evidence: Record<string, unknown> | null;
  createdBy: string | null;
  createdAt: Date;
}

export interface EvaluationRepository {
  append(record: EvaluationRecord): Promise<void>;
  get(id: string): Promise<EvaluationRecord | null>;
  list(query?: AeePageQuery & {
    subjectType?: string;
    subjectId?: string;
    suite?: string;
  }): Promise<AeePage<EvaluationRecord>>;
}

export interface EvolutionVersionRecord {
  id: string;
  lineage: string;
  version: string;
  parentVersionId: string | null;
  status: string;
  artifactHash: string | null;
  manifest: Record<string, unknown> | null;
  gates: Record<string, unknown> | null;
  createdBy: string | null;
  createdAt: Date;
}

export interface PromotionRequestRecord {
  id: string;
  versionId: string;
  targetEnvironment: string;
  status: string;
  decision: string;
  reasons: unknown[] | null;
  requestedBy: string | null;
  createdAt: Date;
}

export interface EvolutionRepository {
  appendVersion(record: EvolutionVersionRecord): Promise<void>;
  appendPromotionRequest(record: PromotionRequestRecord): Promise<void>;
  getVersion(id: string): Promise<EvolutionVersionRecord | null>;
  listVersions(query?: AeePageQuery & {
    lineage?: string;
  }): Promise<AeePage<EvolutionVersionRecord>>;
  listPromotionRequests(query?: AeePageQuery & {
    versionId?: string;
    status?: string;
  }): Promise<AeePage<PromotionRequestRecord>>;
}

export interface RecoveryRecord {
  id: string;
  sourceType: string;
  sourceId: string;
  status: string;
  diagnosis: Record<string, unknown> | null;
  actionPlan: Record<string, unknown> | null;
  executed: boolean;
  createdAt: Date;
}

export interface RecoveryRepository {
  append(record: RecoveryRecord): Promise<void>;
  get(id: string): Promise<RecoveryRecord | null>;
  list(query?: AeePageQuery & {
    sourceType?: string;
    sourceId?: string;
    status?: string;
  }): Promise<AeePage<RecoveryRecord>>;
}
