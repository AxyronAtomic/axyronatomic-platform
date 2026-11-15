import { randomUUID } from "node:crypto";
import type {
  CycleRecord,
  CycleState,
  CycleTransitionRecord,
  EvidenceClass,
  GovernanceEngineId,
  GovernanceStore,
} from "@axyron/aee-contracts";
import { hashCanonical, requiredString } from "../governance/canonical.ts";
import type { AuthorizationService } from "../authorization/service.ts";
import type { EvidenceService } from "../evidence/service.ts";

export type CycleErrorCode =
  | "invalid_request"
  | "cycle_not_found"
  | "cycle_terminal"
  | "cycle_paused"
  | "cycle_canceled"
  | "cycle_timeout"
  | "cycle_budget_exhausted"
  | "invalid_transition"
  | "cycle_concurrency_conflict"
  | "idempotency_conflict"
  | "authorization_required"
  | "authorization_not_consumed"
  | "evidence_verification_required"
  | "actor_not_allowed";

export class CycleError extends Error {
  readonly code: CycleErrorCode;
  constructor(code: CycleErrorCode) {
    super(`aee_cycle_${code}`);
    this.name = "CycleError";
    this.code = code;
  }
}

interface TransitionDefinition {
  action: string;
  to: CycleState;
  phase: string;
  engine: GovernanceEngineId;
  output: Record<string, unknown>;
}

const TRANSITIONS: Record<CycleState, TransitionDefinition[]> = {
  created: [{ action: "start_research", to: "researching", phase: "research", engine: "research", output: { localResearch: true, externalCrawling: false } }],
  researching: [{ action: "complete_research", to: "planning", phase: "memory_record", engine: "memory", output: { recordedLocally: true } }],
  planning: [{ action: "request_authorization", to: "awaiting_authorization", phase: "authorization", engine: "atomic_core", output: { authorizationRequired: true } }],
  awaiting_authorization: [{ action: "authorize", to: "experimenting", phase: "authorization", engine: "atomic_core", output: { authorizationRequired: true } }],
  experimenting: [{ action: "complete_experiment", to: "executing", phase: "experiment", engine: "experiment", output: { simulatedExperiment: true } }],
  executing: [{ action: "complete_execution", to: "evaluating", phase: "execution", engine: "training", output: { simulatedTraining: true, realTraining: false } }],
  evaluating: [{ action: "complete_evaluation", to: "learning", phase: "evaluation", engine: "evaluation", output: { localEvaluation: true, independentEvidenceRequired: true } }],
  learning: [{ action: "complete_learning", to: "decided", phase: "learning", engine: "learning", output: { localLearning: true, modelWeightsMutated: false } }],
  decided: [{ action: "finalize", to: "completed", phase: "decision", engine: "evolution", output: { promoted: false, localDecisionOnly: true } }],
  paused: [],
  canceled: [],
  failed: [],
  recovering: [
    { action: "recover", to: "decided", phase: "recovery", engine: "recovery", output: { recoveryPlanOnly: true, realInfraAction: false } },
    { action: "fail", to: "failed", phase: "recovery", engine: "recovery", output: { recoveryFailed: true } },
  ],
  completed: [],
};

const ACTIVE_STATES: CycleState[] = ["created", "researching", "planning", "awaiting_authorization", "experimenting", "executing", "evaluating", "learning", "decided", "recovering"];
const TERMINAL_STATUSES = new Set(["completed", "canceled", "failed"]);

export interface CreateCycleInput {
  actorId: string;
  correlationId?: string;
  idempotencyKey: string;
  maxSteps: number;
  maxCost: number;
  timeoutMs: number;
  evidenceId?: string | null;
  artifactId?: string | null;
  commitSha?: string | null;
}

export interface AdvanceCycleInput {
  cycleId: string;
  actorId: string;
  action: string;
  stepKey: string;
  cost?: number;
  authorizationRequestId?: string;
  authorizationNonce?: string;
  evidenceId?: string;
  artifactId?: string;
  commitSha?: string;
  minimumEvidenceClass?: EvidenceClass;
}

export interface CycleResult {
  cycle: CycleRecord;
  transition: CycleTransitionRecord;
  idempotent: boolean;
  output: Record<string, unknown> | null;
}

export interface CycleServiceOptions {
  now?: () => Date;
  nextId?: () => string;
  authorization?: AuthorizationService;
  evidence?: EvidenceService;
}

function terminal(cycle: CycleRecord): boolean {
  return TERMINAL_STATUSES.has(cycle.status) || ["completed", "canceled", "failed"].includes(cycle.state);
}

function publicTransition(transition: CycleTransitionRecord): CycleTransitionRecord {
  if (!transition.output) return transition;
  const { _cycleRequestHash: _cycleInternal, _cycleControlRequestHash: _controlInternal, _cycleControlAction: _controlAction, ...output } = transition.output;
  return { ...transition, output };
}

export class CycleService {
  private readonly now: () => Date;
  private readonly nextId: () => string;
  private readonly authorization?: AuthorizationService;
  private readonly evidence?: EvidenceService;

  constructor(private readonly store: GovernanceStore, options: CycleServiceOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.nextId = options.nextId ?? (() => randomUUID());
    this.authorization = options.authorization;
    this.evidence = options.evidence;
  }

  private assertCreateRequestMatches(existing: CycleRecord, input: CreateCycleInput, actorId: string): void {
    const requestedCorrelationId = input.correlationId;
    const originalTimeoutMs = existing.timeoutAt.getTime() - existing.createdAt.getTime();
    if (existing.createdBy !== actorId
      || existing.budget.maxSteps !== input.maxSteps
      || existing.budget.maxCost !== input.maxCost
      || originalTimeoutMs !== input.timeoutMs
      || (requestedCorrelationId !== undefined && existing.correlationId !== requestedCorrelationId)) {
      throw new CycleError("idempotency_conflict");
    }
  }

  async validateCreate(input: CreateCycleInput): Promise<void> {
    const actorId = requiredString(input.actorId, "actor_id", 1, 200);
    const idempotencyKey = requiredString(input.idempotencyKey, "idempotency_key", 8, 200);
    if (!Number.isSafeInteger(input.maxSteps) || input.maxSteps < 1 || input.maxSteps > 1000
      || !Number.isSafeInteger(input.maxCost) || input.maxCost < 1 || input.maxCost > 1_000_000
      || !Number.isSafeInteger(input.timeoutMs) || input.timeoutMs < 1_000 || input.timeoutMs > 24 * 60 * 60_000) {
      throw new CycleError("invalid_request");
    }
    if (input.correlationId) requiredString(input.correlationId, "correlation_id", 8, 200);
    await this.store.transaction(async (tx) => {
      const actor = await tx.getActor(actorId);
      if (!actor || actor.status !== "active") throw new CycleError("actor_not_allowed");
      const existing = await tx.findCycleByIdempotency(actorId, idempotencyKey);
      if (existing) this.assertCreateRequestMatches(existing, input, actorId);
    });
  }

  async create(input: CreateCycleInput): Promise<CycleRecord> {
    const actorId = requiredString(input.actorId, "actor_id", 1, 200);
    const idempotencyKey = requiredString(input.idempotencyKey, "idempotency_key", 8, 200);
    const correlationId = input.correlationId ? requiredString(input.correlationId, "correlation_id", 8, 200) : this.nextId();
    if (!Number.isSafeInteger(input.maxSteps) || input.maxSteps < 1 || input.maxSteps > 1000) throw new CycleError("invalid_request");
    if (!Number.isSafeInteger(input.maxCost) || input.maxCost < 1 || input.maxCost > 1_000_000) throw new CycleError("invalid_request");
    if (!Number.isSafeInteger(input.timeoutMs) || input.timeoutMs < 1_000 || input.timeoutMs > 24 * 60 * 60_000) throw new CycleError("invalid_request");
    const now = this.now();

    return this.store.transaction(async (tx) => {
      const actor = await tx.getActor(actorId);
      if (!actor || actor.status !== "active") throw new CycleError("actor_not_allowed");
      const existing = await tx.findCycleByIdempotency(actorId, idempotencyKey);
      if (existing) {
        this.assertCreateRequestMatches(existing, input, actorId);
        return existing;
      }
      const cycle: CycleRecord = {
        id: this.nextId(),
        correlationId,
        state: "created",
        status: "active",
        createdBy: actorId,
        idempotencyKey,
        budget: { maxSteps: input.maxSteps, maxCost: input.maxCost, usedSteps: 0, usedCost: 0 },
        timeoutAt: new Date(now.getTime() + input.timeoutMs),
        pauseRequested: false,
        cancelRequested: false,
        version: 1,
        lastError: null,
        createdAt: now,
        updatedAt: now,
      };
      await tx.insertCycle(cycle);
      return cycle;
    });
  }

  async advance(input: AdvanceCycleInput): Promise<CycleResult> {
    const cycleId = requiredString(input.cycleId, "cycle_id", 1, 200);
    const actorId = requiredString(input.actorId, "actor_id", 1, 200);
    const action = requiredString(input.action, "action", 2, 120);
    const stepKey = requiredString(input.stepKey, "step_key", 8, 200);
    const cost = input.cost === undefined ? 1 : input.cost;
    if (!Number.isSafeInteger(cost) || cost < 0 || cost > 10_000) throw new CycleError("invalid_request");
    const now = this.now();
    const requestHash = hashCanonical({
      cycleId, actorId, action, stepKey, cost,
      evidenceId: input.evidenceId ?? null,
      artifactId: input.artifactId ?? null,
      commitSha: input.commitSha ?? null,
      minimumEvidenceClass: input.minimumEvidenceClass ?? null,
    });
    const withRequestHash = (output: Record<string, unknown> | null): Record<string, unknown> | null =>
      output ? { ...output, _cycleRequestHash: requestHash } : { _cycleRequestHash: requestHash };
    const existing = await this.store.transaction(async (tx) => {
      const transition = await tx.findCycleTransition(cycleId, stepKey);
      if (!transition) return null;
      const cycle = await tx.getCycle(cycleId);
      if (!cycle) throw new CycleError("cycle_not_found");
      await this.assertActor(tx, cycle, actorId);
      if (transition.actor !== actorId) throw new CycleError("actor_not_allowed");
      if (transition.reason !== action && transition.reason !== `cycle_timeout:${action}` && transition.reason !== `cycle_budget_exhausted:${action}`) {
        throw new CycleError("invalid_transition");
      }
      if (transition.output?._cycleRequestHash !== requestHash) throw new CycleError("idempotency_conflict");
      return { cycle, transition };
    });
    if (existing) return { cycle: existing.cycle, transition: publicTransition(existing.transition), idempotent: true, output: publicTransition(existing.transition).output };

    // Domain services own their own transactions. Resolve authorization and
    // evidence before opening the cycle mutation transaction so SQLite cannot
    // deadlock on a nested transaction.
    const preflight = await this.store.transaction(async (tx) => {
      const cycle = await tx.getCycle(cycleId);
      if (!cycle) throw new CycleError("cycle_not_found");
      await this.assertActor(tx, cycle, actorId);
      if (terminal(cycle)) throw new CycleError("cycle_terminal");
      if (cycle.status === "paused") throw new CycleError("cycle_paused");
      const definition = TRANSITIONS[cycle.state].find((entry) => entry.action === action);
      if (!definition) throw new CycleError("invalid_transition");
      if (!["recovering", "decided"].includes(cycle.state) && now > cycle.timeoutAt) {
        return { kind: "recover" as const, cycle, reason: "cycle_timeout" as const };
      }
      if (!["recovering", "decided"].includes(cycle.state) && (cycle.budget.usedSteps + 1 > cycle.budget.maxSteps || cycle.budget.usedCost + cost > cycle.budget.maxCost)) {
        return { kind: "recover" as const, cycle, reason: "cycle_budget_exhausted" as const };
      }
      return { kind: "advance" as const, cycle, definition };
    });

    const definition = preflight.kind === "advance" ? preflight.definition : null;
    // Validate read-only completion evidence before consuming the one-time
    // authorization. Failed preconditions must not burn an otherwise valid grant.
    if (definition?.action === "finalize") {
      if (!this.evidence) throw new CycleError("evidence_verification_required");
      const evidenceId = input.evidenceId;
      const artifactId = input.artifactId;
      const commitSha = input.commitSha;
      if (!evidenceId || !artifactId || !commitSha) throw new CycleError("evidence_verification_required");
      await this.evidence.requireVerified({
        evidenceId,
        targetArtifactId: artifactId,
        targetCommitSha: commitSha,
        minimumClass: input.minimumEvidenceClass ?? "integration",
      });
    }

    if (!this.authorization) throw new CycleError("authorization_required");
    if (!input.authorizationRequestId || !input.authorizationNonce) throw new CycleError("authorization_required");
    const authorizationPayload: Record<string, unknown> = { cycleId, action, stepKey, cost };
    for (const key of ["evidenceId", "artifactId", "commitSha", "minimumEvidenceClass"] as const) {
      if (input[key] !== undefined) authorizationPayload[key] = input[key];
    }
    // Authorization consumption and the cycle mutation must share the exact
    // GovernanceTransaction. A rollback now restores both sides if any write fails.
    try {
      return await this.store.transaction(async (tx) => {
        const cycle = await tx.getCycle(cycleId);
        if (!cycle) throw new CycleError("cycle_not_found");
        await this.assertActor(tx, cycle, actorId);
        if (cycle.version !== preflight.cycle.version) throw new CycleError("cycle_concurrency_conflict");
        if (terminal(cycle)) throw new CycleError("cycle_terminal");
        if (cycle.status === "paused") throw new CycleError("cycle_paused");

        const authorization = await this.authorization!.consumeForActionInTransaction(tx, {
          requestId: input.authorizationRequestId!,
          actorId,
          nonce: input.authorizationNonce!,
          engine: "atomic_core",
          action: "cycle_advance",
          resource: { type: "aee_core", id: "core" },
          payload: authorizationPayload,
          allowConsumedReplay: true,
        });
        if (!authorization.consumed) throw new CycleError("authorization_not_consumed");

        if (preflight.kind === "recover") {
          return this.recoverInTransaction(
            tx, cycle, stepKey, preflight.reason, action, actorId,
            withRequestHash({ error: preflight.reason, requestedAction: action })!, now,
          );
        }
        if (!definition) throw new CycleError("invalid_transition");
        if (![ "recovering", "decided" ].includes(cycle.state) && now > cycle.timeoutAt) {
          return this.recoverInTransaction(tx, cycle, stepKey, "cycle_timeout", action, actorId,
            withRequestHash({ error: "cycle_timeout", requestedAction: action })!, now);
        }
        if (![ "recovering", "decided" ].includes(cycle.state) &&
          (cycle.budget.usedSteps + 1 > cycle.budget.maxSteps || cycle.budget.usedCost + cost > cycle.budget.maxCost)) {
          return this.recoverInTransaction(tx, cycle, stepKey, "cycle_budget_exhausted", action, actorId,
            withRequestHash({ error: "cycle_budget_exhausted", requestedAction: action })!, now);
        }
        const transition = await this.recordTransition(
          tx, cycle, stepKey, cycle.state, definition.to, definition.phase,
          definition.engine, actorId, definition.action, withRequestHash(definition.output), now,
        );
        const nextStatus = definition.to === "completed" ? "completed" as const : cycle.status;
        const updated = await tx.updateCycle(cycle.id, cycle.version, {
          state: definition.to,
          status: nextStatus,
          budget: { ...cycle.budget, usedSteps: cycle.budget.usedSteps + 1, usedCost: cycle.budget.usedCost + cost },
          lastError: null,
          updatedAt: now,
        });
        if (!updated) throw new CycleError("cycle_concurrency_conflict");
        return { cycle: updated, transition: publicTransition(transition), idempotent: false, output: publicTransition(transition).output };
      });
    } catch (error) {
      if ((error as { code?: string }).code === "unique_violation" || (error as { code?: string }).code === "cycle_concurrency_conflict") {
        const raced = await this.store.transaction(async (tx) => {
          const transition = await tx.findCycleTransition(cycleId, stepKey);
          if (!transition) return null;
          const cycle = await tx.getCycle(cycleId);
          if (!cycle) return null;
          await this.assertActor(tx, cycle, actorId);
          if (transition.actor !== actorId) throw new CycleError("actor_not_allowed");
          if (transition.reason !== action && transition.reason !== `cycle_timeout:${action}` && transition.reason !== `cycle_budget_exhausted:${action}`) {
            throw new CycleError("invalid_transition");
          }
          if (transition.output?._cycleRequestHash !== requestHash) throw new CycleError("idempotency_conflict");
          return { cycle, transition };
        });
        if (raced) return { cycle: raced.cycle, transition: publicTransition(raced.transition), idempotent: true, output: publicTransition(raced.transition).output };
      }
      throw error;
    }
    try {
      return await this.store.transaction(async (tx) => {
        const cycle = await tx.getCycle(cycleId);
        if (!cycle) throw new CycleError("cycle_not_found");
        if (cycle.version !== preflight.cycle.version) throw new CycleError("cycle_concurrency_conflict");
        await this.assertActor(tx, cycle, actorId);
        if (terminal(cycle)) throw new CycleError("cycle_terminal");
        if (cycle.status === "paused") throw new CycleError("cycle_paused");
        if (!["recovering", "decided"].includes(cycle.state) && now > cycle.timeoutAt) {
          return this.recoverInTransaction(tx, cycle, stepKey, "cycle_timeout", action, actorId, withRequestHash({ error: "cycle_timeout", requestedAction: action })!, now);
        }
        if (!["recovering", "decided"].includes(cycle.state) && (cycle.budget.usedSteps + 1 > cycle.budget.maxSteps || cycle.budget.usedCost + cost > cycle.budget.maxCost)) {
          return this.recoverInTransaction(tx, cycle, stepKey, "cycle_budget_exhausted", action, actorId, withRequestHash({ error: "cycle_budget_exhausted", requestedAction: action })!, now);
        }
        const transition = await this.recordTransition(tx, cycle, stepKey, cycle.state, definition.to, definition.phase, definition.engine, actorId, definition.action, withRequestHash(definition.output), now);
        const nextStatus = definition.to === "completed" ? "completed" as const : cycle.status;
        const updated = await tx.updateCycle(cycle.id, cycle.version, {
          state: definition.to,
          status: nextStatus,
          budget: {
            ...cycle.budget,
            usedSteps: cycle.budget.usedSteps + 1,
            usedCost: cycle.budget.usedCost + cost,
          },
          lastError: null,
          updatedAt: now,
        });
        if (!updated) throw new CycleError("cycle_concurrency_conflict");
        return { cycle: updated, transition: publicTransition(transition), idempotent: false, output: publicTransition(transition).output };
      });
    } catch (error) {
      if ((error as { code?: string }).code === "unique_violation" || (error as { code?: string }).code === "cycle_concurrency_conflict") {
        const raced = await this.store.transaction(async (tx) => {
          const transition = await tx.findCycleTransition(cycleId, stepKey);
          if (!transition) return null;
          const cycle = await tx.getCycle(cycleId);
          if (!cycle) return null;
          await this.assertActor(tx, cycle, actorId);
          if (transition.actor !== actorId) throw new CycleError("actor_not_allowed");
          if (transition.reason !== action && transition.reason !== `cycle_timeout:${action}` && transition.reason !== `cycle_budget_exhausted:${action}`) {
            throw new CycleError("invalid_transition");
          }
          if (transition.output?._cycleRequestHash !== requestHash) throw new CycleError("idempotency_conflict");
          return { cycle, transition };
        });
        if (raced) {
          return { cycle: raced.cycle, transition: publicTransition(raced.transition), idempotent: true, output: publicTransition(raced.transition).output };
        }
      }
      throw error;
    }
  }

  private async assertActor(
    tx: Parameters<Parameters<GovernanceStore["transaction"]>[0]>[0],
    cycle: CycleRecord,
    actorId: string,
  ): Promise<void> {
    const actor = await tx.getActor(actorId);
    if (!actor || actor.status !== "active") throw new CycleError("actor_not_allowed");
    if (cycle.createdBy !== actorId && actor.role !== "admin") throw new CycleError("actor_not_allowed");
  }

  private async recover(
    cycle: CycleRecord,
    actorId: string,
    stepKey: string,
    reason: CycleErrorCode,
    requestedAction: string,
    output: Record<string, unknown>,
    now: Date,
  ): Promise<CycleResult> {
    return this.store.transaction(async (tx) => this.recoverInTransaction(tx, cycle, stepKey, reason, requestedAction, actorId, output, now));
  }

  private async recoverInTransaction(
    tx: Parameters<Parameters<GovernanceStore["transaction"]>[0]>[0],
    cycle: CycleRecord,
    stepKey: string,
    reason: CycleErrorCode,
    requestedAction: string,
    actorId: string,
    output: Record<string, unknown>,
    now: Date,
  ): Promise<CycleResult> {
    const transition = await this.recordTransition(tx, cycle, stepKey, cycle.state, "recovering", "failure", "recovery", actorId, `${reason}:${requestedAction}`, output, now);
    const updated = await tx.updateCycle(cycle.id, cycle.version, {
      state: "recovering", status: "active", lastError: reason, updatedAt: now,
    });
    if (!updated) throw new CycleError("cycle_concurrency_conflict");
    return { cycle: updated, transition: publicTransition(transition), idempotent: false, output: publicTransition(transition).output };
  }

  async validateControl(input: {
    cycleId: string; actorId: string; reason: string; idempotencyKey: string;
  }, action: "cycle_pause" | "cycle_resume" | "cycle_cancel"): Promise<void> {
    const cycleId = requiredString(input.cycleId, "cycle_id", 1, 200);
    const actorId = requiredString(input.actorId, "actor_id", 1, 200);
    const reason = requiredString(input.reason, "reason", 3, 500);
    const idempotencyKey = requiredString(input.idempotencyKey, "idempotency_key", 8, 200);
    await this.store.transaction(async (tx) => {
      const cycle = await tx.getCycle(cycleId);
      if (!cycle) throw new CycleError("cycle_not_found");
      await this.assertActor(tx, cycle, actorId);
      const stepKey = `control:${idempotencyKey}`;
      const requestHash = hashCanonical({ cycleId, actorId, action, reason });
      const prior = await tx.findCycleTransition(cycleId, stepKey);
      if (prior) {
        if (prior.actor !== actorId) throw new CycleError("actor_not_allowed");
        if (prior.output?._cycleControlRequestHash !== requestHash || prior.output?._cycleControlAction !== action) {
          throw new CycleError("idempotency_conflict");
        }
        return;
      }
      if (terminal(cycle)) throw new CycleError("cycle_terminal");
      if (action === "cycle_resume" && cycle.status !== "paused") throw new CycleError("invalid_transition");
    });
  }

  async pause(input: { cycleId: string; actorId: string; reason: string; idempotencyKey?: string }): Promise<CycleRecord> {
    return this.control(input, "paused", "cycle_pause");
  }

  async resume(input: { cycleId: string; actorId: string; reason: string; idempotencyKey?: string }): Promise<CycleRecord> {
    return this.control(input, "active", "cycle_resume");
  }

  async cancel(input: { cycleId: string; actorId: string; reason: string; idempotencyKey?: string }): Promise<CycleRecord> {
    const cycleId = requiredString(input.cycleId, "cycle_id", 1, 200);
    const actorId = requiredString(input.actorId, "actor_id", 1, 200);
    const reason = requiredString(input.reason, "reason", 3, 500);
    const idempotencyKey = requiredString(input.idempotencyKey ?? this.nextId(), "idempotency_key", 8, 200);
    const now = this.now();
    return this.store.transaction(async (tx) => {
      const cycle = await tx.getCycle(cycleId);
      if (!cycle) throw new CycleError("cycle_not_found");
      await this.assertActor(tx, cycle, actorId);
      const stepKey = `control:${idempotencyKey}`;
      const requestHash = hashCanonical({ cycleId, actorId, action: "cycle_cancel", reason });
      const prior = await tx.findCycleTransition(cycleId, stepKey);
      if (prior) {
        if (prior.actor !== actorId) throw new CycleError("actor_not_allowed");
        if (prior.output?._cycleControlRequestHash !== requestHash || prior.output?._cycleControlAction !== "cycle_cancel") throw new CycleError("idempotency_conflict");
        return cycle;
      }
      if (terminal(cycle)) throw new CycleError("cycle_terminal");
      await this.recordTransition(tx, cycle, stepKey, cycle.state, "canceled", "control", "atomic_core", actorId, reason, {
        canceled: true, _cycleControlRequestHash: requestHash, _cycleControlAction: "cycle_cancel",
      }, now);
      const updated = await tx.updateCycle(cycle.id, cycle.version, {
        state: "canceled", status: "canceled", cancelRequested: true, lastError: "canceled_by_actor", updatedAt: now,
      });
      if (!updated) throw new CycleError("cycle_concurrency_conflict");
      return updated;
    });
  }

  async get(cycleId: string): Promise<{ cycle: CycleRecord; transitions: CycleTransitionRecord[] }> {
    const id = requiredString(cycleId, "cycle_id", 1, 200);
    return this.store.transaction(async (tx) => {
      const cycle = await tx.getCycle(id);
      if (!cycle) throw new CycleError("cycle_not_found");
      const transitions = await tx.listCycleTransitions(id, 200);
      return { cycle, transitions: transitions.map(publicTransition) };
    });
  }

  private async control(
    input: { cycleId: string; actorId: string; reason: string; idempotencyKey?: string },
    status: "paused" | "active",
    action: string,
  ): Promise<CycleRecord> {
    const cycleId = requiredString(input.cycleId, "cycle_id", 1, 200);
    const actorId = requiredString(input.actorId, "actor_id", 1, 200);
    const reason = requiredString(input.reason, "reason", 3, 500);
    const idempotencyKey = requiredString(input.idempotencyKey ?? this.nextId(), "idempotency_key", 8, 200);
    const now = this.now();
    return this.store.transaction(async (tx) => {
      const cycle = await tx.getCycle(cycleId);
      if (!cycle) throw new CycleError("cycle_not_found");
      await this.assertActor(tx, cycle, actorId);
      const stepKey = `control:${idempotencyKey}`;
      const requestHash = hashCanonical({ cycleId, actorId, action, reason });
      const prior = await tx.findCycleTransition(cycleId, stepKey);
      if (prior) {
        if (prior.actor !== actorId) throw new CycleError("actor_not_allowed");
        if (prior.output?._cycleControlRequestHash !== requestHash || prior.output?._cycleControlAction !== action) throw new CycleError("idempotency_conflict");
        return cycle;
      }
      if (terminal(cycle)) throw new CycleError("cycle_terminal");
      if (status === "active" && cycle.status !== "paused") throw new CycleError("invalid_transition");
      await this.recordTransition(tx, cycle, stepKey, cycle.state, cycle.state, "control", "atomic_core", actorId, reason, {
        [action]: true, _cycleControlRequestHash: requestHash, _cycleControlAction: action,
      }, now);
      const updated = await tx.updateCycle(cycle.id, cycle.version, {
        status,
        pauseRequested: status === "paused",
        updatedAt: now,
      });
      if (!updated) throw new CycleError("cycle_concurrency_conflict");
      return updated;
    });
  }

  private async recordTransition(
    tx: Parameters<Parameters<GovernanceStore["transaction"]>[0]>[0],
    cycle: CycleRecord,
    stepKey: string,
    fromState: CycleState,
    toState: CycleState,
    phase: string,
    engine: GovernanceEngineId,
    actor: string,
    reason: string,
    output: Record<string, unknown> | null,
    now: Date,
  ): Promise<CycleTransitionRecord> {
    const previousHash = await tx.getLastCycleTransitionHash(cycle.id);
    const id = this.nextId();
    const entryHash = hashCanonical({
      id, cycleId: cycle.id, stepKey, fromState, toState, phase, engine, actor, reason, output, previousHash,
      createdAt: now.toISOString(),
    });
    const transition: CycleTransitionRecord = {
      id, cycleId: cycle.id, stepKey, fromState, toState, phase, engine, actor, reason, output, previousHash, entryHash, createdAt: now,
    };
    await tx.insertCycleTransition(transition);
    return transition;
  }
}

export function cycleStateMachine(): Record<CycleState, string[]> {
  return Object.fromEntries(Object.entries(TRANSITIONS).map(([state, entries]) => [state, entries.map((entry) => entry.action)])) as Record<CycleState, string[]>;
}

export function activeCycleStates(): CycleState[] {
  return [...ACTIVE_STATES];
}
