/**
 * Driver-neutral governance contracts for the AXYRON Autonomous Evolution
 * Engine: authorization, independent evidence verification and controlled
 * cycle orchestration.
 *
 * These contracts describe local, auditable persistence. They do not grant
 * production authorization or permit real external side effects.
 */

export type GovernanceEngineId =
  | "atomic_core"
  | "memory"
  | "learning"
  | "research"
  | "optimization"
  | "training"
  | "experiment"
  | "evaluation"
  | "evolution"
  | "recovery";

export type AuthorizationRisk = "read" | "local_write" | "sensitive" | "real_effect";
export type AuthorizationDecision = "allow" | "block" | "approval_required";
export type AuthorizationRequestStatus =
  | "pending"
  | "approved"
  | "denied"
  | "consumed"
  | "expired";

export interface GovernanceActorRecord {
  id: string;
  role: string;
  status: string;
}

export interface AuthorizationGrantRecord {
  id: string;
  actorId: string;
  permission: string;
  resourceType: string;
  resourceId: string;
  grantedBy: string;
  reason: string;
  idempotencyKey: string;
  maxUses: number;
  usedCount: number;
  validFrom: Date;
  expiresAt: Date;
  revokedAt: Date | null;
  revokedBy: string | null;
  revokedReason: string | null;
  createdAt: Date;
}

export interface AuthorizationRequestRecord {
  id: string;
  actorId: string;
  engine: GovernanceEngineId;
  action: string;
  permission: string;
  risk: AuthorizationRisk;
  resourceType: string;
  resourceId: string;
  payloadHash: string;
  nonce: string;
  idempotencyKey: string;
  requestHash: string;
  status: AuthorizationRequestStatus;
  decision: AuthorizationDecision;
  reason: string;
  approvalsRequired: number;
  approvalsReceived: number;
  grantId: string | null;
  createdAt: Date;
  expiresAt: Date;
  decidedAt: Date | null;
  consumedAt: Date | null;
  meta: Record<string, unknown> | null;
}

export interface AuthorizationApprovalRecord {
  id: string;
  requestId: string;
  approverId: string;
  decision: "approve" | "reject";
  nonce: string;
  comment: string | null;
  createdAt: Date;
  expiresAt: Date;
}

export interface AuthorizationDecisionRecord {
  id: string;
  requestId: string;
  actorId: string;
  action: string;
  decision: AuthorizationDecision;
  reason: string;
  policy: Record<string, unknown>;
  previousHash: string | null;
  entryHash: string;
  createdAt: Date;
}

export interface ReplayNonceRecord {
  id: string;
  actorId: string;
  scope: string;
  nonce: string;
  createdAt: Date;
  expiresAt: Date;
}

export type EvidenceClass = "unit" | "integration" | "production";
export type EvidenceVerificationStatus = "verified" | "rejected";

export interface EvidenceRecord {
  id: string;
  artifactId: string;
  artifactType: string;
  commitSha: string;
  artifactHash: string;
  fileHashes: Record<string, string>;
  provenance: Record<string, unknown>;
  executorIdentity: string;
  environment: Record<string, unknown>;
  command: string;
  rawResult: Record<string, unknown>;
  evidenceClass: EvidenceClass;
  generatedBy: string;
  metadata: Record<string, unknown> | null;
  evidenceHash: string;
  createdAt: Date;
}

export interface EvidenceVerificationRecord {
  id: string;
  evidenceId: string;
  verifierIdentity: string;
  verifierVersion: string;
  targetArtifactId: string;
  targetCommitSha: string;
  expectedEvidenceHash: string;
  actualEvidenceHash: string;
  status: EvidenceVerificationStatus;
  checks: Record<string, unknown>;
  reason: string;
  createdAt: Date;
}

export type CycleState =
  | "created"
  | "researching"
  | "planning"
  | "awaiting_authorization"
  | "experimenting"
  | "executing"
  | "evaluating"
  | "learning"
  | "decided"
  | "completed"
  | "paused"
  | "canceled"
  | "failed"
  | "recovering";
export type CycleStatus = "active" | "paused" | "completed" | "canceled" | "failed";

export interface CycleBudget {
  maxSteps: number;
  maxCost: number;
  usedSteps: number;
  usedCost: number;
}

export interface CycleRecord {
  id: string;
  correlationId: string;
  state: CycleState;
  status: CycleStatus;
  createdBy: string;
  idempotencyKey: string;
  budget: CycleBudget;
  timeoutAt: Date;
  pauseRequested: boolean;
  cancelRequested: boolean;
  version: number;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CycleTransitionRecord {
  id: string;
  cycleId: string;
  stepKey: string;
  fromState: CycleState;
  toState: CycleState;
  phase: string;
  engine: GovernanceEngineId;
  actor: string;
  reason: string;
  output: Record<string, unknown> | null;
  previousHash: string | null;
  entryHash: string;
  createdAt: Date;
}

export interface GovernanceTransaction {
  getActor(actorId: string): Promise<GovernanceActorRecord | null>;

  findRequestByNonce(actorId: string, nonce: string): Promise<AuthorizationRequestRecord | null>;
  findRequestByIdempotency(actorId: string, key: string): Promise<AuthorizationRequestRecord | null>;
  getAuthorizationRequest(id: string): Promise<AuthorizationRequestRecord | null>;
  insertAuthorizationRequest(record: AuthorizationRequestRecord): Promise<void>;
  updateAuthorizationRequest(
    id: string,
    patch: Partial<Pick<AuthorizationRequestRecord,
      "status" | "decision" | "reason" | "approvalsReceived" | "decidedAt" | "consumedAt">>,
  ): Promise<void>;
  consumeAuthorizationRequest(id: string, at: Date): Promise<boolean>;

  insertApproval(record: AuthorizationApprovalRecord): Promise<void>;
  getApproval(requestId: string, approverId: string): Promise<AuthorizationApprovalRecord | null>;
  countApprovals(requestId: string): Promise<number>;

  insertGrant(record: AuthorizationGrantRecord): Promise<void>;
  getGrant(id: string): Promise<AuthorizationGrantRecord | null>;
  findValidGrant(input: {
    actorId: string;
    permission: string;
    resourceType: string;
    resourceId: string;
    at: Date;
  }): Promise<AuthorizationGrantRecord | null>;
  consumeGrant(id: string, at: Date): Promise<boolean>;
  revokeGrant(input: {
    id: string;
    actorId: string;
    reason: string;
    at: Date;
  }): Promise<boolean>;
  findGrantByIdempotency(grantedBy: string, key: string): Promise<AuthorizationGrantRecord | null>;

  insertDecision(record: AuthorizationDecisionRecord): Promise<void>;
  getLastDecisionHash(): Promise<string | null>;
  listDecisions(limit: number): Promise<AuthorizationDecisionRecord[]>;

  insertReplayNonce(record: ReplayNonceRecord): Promise<boolean>;

  insertEvidence(record: EvidenceRecord): Promise<void>;
  getEvidence(id: string): Promise<EvidenceRecord | null>;
  findEvidenceByHash(hash: string): Promise<EvidenceRecord | null>;
  insertEvidenceVerification(record: EvidenceVerificationRecord): Promise<void>;
  listEvidenceVerifications(evidenceId: string): Promise<EvidenceVerificationRecord[]>;
  findVerifiedEvidence(input: {
    evidenceId: string;
    targetArtifactId: string;
    targetCommitSha: string;
    minimumClass: EvidenceClass;
  }): Promise<EvidenceVerificationRecord | null>;

  insertCycle(record: CycleRecord): Promise<void>;
  findCycleByIdempotency(actorId: string, key: string): Promise<CycleRecord | null>;
  getCycle(id: string): Promise<CycleRecord | null>;
  updateCycle(
    id: string,
    expectedVersion: number,
    patch: Partial<Pick<CycleRecord,
      "state" | "status" | "budget" | "pauseRequested" | "cancelRequested" |
      "lastError" | "updatedAt">>,
  ): Promise<CycleRecord | null>;
  insertCycleTransition(record: CycleTransitionRecord): Promise<void>;
  findCycleTransition(cycleId: string, stepKey: string): Promise<CycleTransitionRecord | null>;
  getLastCycleTransitionHash(cycleId: string): Promise<string | null>;
  listCycleTransitions(cycleId: string, limit: number): Promise<CycleTransitionRecord[]>;
}

export interface GovernanceStore {
  transaction<T>(work: (tx: GovernanceTransaction) => Promise<T>): Promise<T>;
}
