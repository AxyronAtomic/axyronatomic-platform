import { randomUUID } from "node:crypto";
import type {
  AuthorizationDecisionRecord,
  AuthorizationGrantRecord,
  AuthorizationRequestRecord,
  AuthorizationRisk,
  GovernanceEngineId,
  GovernanceStore,
  GovernanceTransaction,
} from "@axyron/aee-contracts";
import { canonicalJson, hashCanonical, requiredString, sha256Hex } from "../governance/canonical.ts";
import { listActionPolicies, resolveActionPolicy, roleHasPermission, type AuthorizationActionPolicy } from "./policy.ts";

export type AuthorizationErrorCode =
  | "invalid_request"
  | "idempotency_conflict"
  | "nonce_replayed"
  | "actor_not_found"
  | "permission_denied"
  | "request_not_found"
  | "request_not_pending"
  | "request_expired"
  | "approval_not_allowed"
  | "approval_conflict"
  | "grant_not_found"
  | "grant_not_allowed"
  | "scope_denied";

export class AuthorizationError extends Error {
  readonly code: AuthorizationErrorCode;
  constructor(code: AuthorizationErrorCode) {
    super(`aee_authorization_${code}`);
    this.name = "AuthorizationError";
    this.code = code;
  }
}

export interface ResourceScope {
  type: string;
  id: string;
}

export interface AuthorizeInput {
  actorId: string;
  engine: GovernanceEngineId;
  action: string;
  resource: ResourceScope;
  payload?: Record<string, unknown>;
  nonce: string;
  idempotencyKey: string;
}

export interface AuthorizationResult {
  ok: boolean;
  requestId: string;
  actorId: string;
  status: AuthorizationRequestRecord["status"];
  decision: AuthorizationRequestRecord["decision"];
  reason: string;
  engine: GovernanceEngineId;
  action: string;
  permission: string;
  risk: AuthorizationRisk;
  resource: ResourceScope;
  grantId: string | null;
  approvalsRequired: number;
  approvalsReceived: number;
  executionPermitted: boolean;
  consumed: boolean;
  expiresAt: Date;
  requestHash: string;
}

export interface ApprovalInput {
  requestId: string;
  approverId: string;
  nonce: string;
  decision: "approve" | "reject";
  comment?: string;
}

export interface GrantInput {
  grantedBy: string;
  actorId: string;
  permission: string;
  resource: ResourceScope;
  maxUses: number;
  expiresInMs: number;
  reason: string;
  nonce: string;
  idempotencyKey: string;
}

export interface RevokeGrantInput {
  actorId: string;
  grantId: string;
  reason: string;
  nonce: string;
}

export interface ConsumeInput {
  requestId: string;
  actorId: string;
  nonce: string;
  /**
   * Permit replay only for callers that enforce their own durable idempotency
   * key after consumeForAction has verified the exact immutable request scope.
   */
  allowConsumedReplay?: boolean;
}

export interface ReleaseConsumedInput {
  requestId: string;
  actorId: string;
  reason?: string;
}

const UNKNOWN_POLICY: AuthorizationActionPolicy = {
  engine: "atomic_core",
  action: "unknown",
  permission: "aee:unknown",
  risk: "real_effect",
  resourceType: "unknown",
  approvalsRequired: 0,
  description: "Unknown actions are denied.",
};

function normalizeAction(action: string): string {
  return action.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
}

function resultFrom(record: AuthorizationRequestRecord): AuthorizationResult {
  return {
    ok: record.decision === "allow" && record.status === "approved",
    requestId: record.id,
    actorId: record.actorId,
    status: record.status,
    decision: record.decision,
    reason: record.reason,
    engine: record.engine,
    action: record.action,
    permission: record.permission,
    risk: record.risk,
    resource: { type: record.resourceType, id: record.resourceId },
    grantId: record.grantId,
    approvalsRequired: record.approvalsRequired,
    approvalsReceived: record.approvalsReceived,
    executionPermitted: record.status === "approved" && record.decision === "allow",
    consumed: record.status === "consumed",
    expiresAt: record.expiresAt,
    requestHash: record.requestHash,
  };
}

function policySnapshot(policy: AuthorizationActionPolicy): Record<string, unknown> {
  return {
    engine: policy.engine,
    action: policy.action,
    permission: policy.permission,
    risk: policy.risk,
    resourceType: policy.resourceType,
    approvalsRequired: policy.approvalsRequired,
  };
}

async function appendDecision(
  tx: GovernanceTransaction,
  input: {
    requestId: string;
    actorId: string;
    action: string;
    decision: AuthorizationDecisionRecord["decision"];
    reason: string;
    policy: Record<string, unknown>;
    now: Date;
    nextId: () => string;
  },
): Promise<void> {
  const previousHash = await tx.getLastDecisionHash();
  const id = input.nextId();
  const entryHash = hashCanonical({
    id,
    requestId: input.requestId,
    actorId: input.actorId,
    action: input.action,
    decision: input.decision,
    reason: input.reason,
    policy: input.policy,
    previousHash,
    createdAt: input.now.toISOString(),
  });
  await tx.insertDecision({
    id,
    requestId: input.requestId,
    actorId: input.actorId,
    action: input.action,
    decision: input.decision,
    reason: input.reason,
    policy: input.policy,
    previousHash,
    entryHash,
    createdAt: input.now,
  });
}

export interface AuthorizationServiceOptions {
  now?: () => Date;
  nextId?: () => string;
  requestTtlMs?: number;
  maxGrantTtlMs?: number;
  approvalTtlMs?: number;
  releaseWindowMs?: number;
}

export class AuthorizationService {
  private readonly now: () => Date;
  private readonly nextId: () => string;
  private readonly requestTtlMs: number;
  private readonly maxGrantTtlMs: number;
  private readonly approvalTtlMs: number;
  private readonly releaseWindowMs: number;

  constructor(private readonly store: GovernanceStore, options: AuthorizationServiceOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.nextId = options.nextId ?? (() => randomUUID());
    this.requestTtlMs = options.requestTtlMs ?? 10 * 60_000;
    this.maxGrantTtlMs = options.maxGrantTtlMs ?? 24 * 60 * 60_000;
    this.approvalTtlMs = options.approvalTtlMs ?? 10 * 60_000;
    this.releaseWindowMs = options.releaseWindowMs ?? 60_000;
  }

  static listPolicies() {
    return listActionPolicies();
  }

  async authorize(input: AuthorizeInput): Promise<AuthorizationResult> {
    const actorId = requiredString(input.actorId, "actor_id", 1, 200);
    const engine = requiredString(input.engine, "engine", 1, 40) as GovernanceEngineId;
    const rawAction = requiredString(input.action, "action", 2, 120);
    const action = normalizeAction(rawAction);
    const resourceType = requiredString(input.resource?.type, "resource_type", 1, 120);
    const resourceId = requiredString(input.resource?.id, "resource_id", 1, 200);
    const nonce = requiredString(input.nonce, "nonce", 8, 200);
    const idempotencyKey = requiredString(input.idempotencyKey, "idempotency_key", 8, 200);
    const payload = input.payload ?? {};
    const payloadHash = hashCanonical(payload);
    const requestHash = hashCanonical({
      actorId, engine, action, resourceType, resourceId, payloadHash,
    });
    const now = this.now();
    const policy = resolveActionPolicy(engine, action);

    return this.store.transaction(async (tx) => {
      const existing = await tx.findRequestByIdempotency(actorId, idempotencyKey);
      if (existing) {
        if (existing.requestHash !== requestHash) throw new AuthorizationError("idempotency_conflict");
        if (existing.status === "pending" && existing.expiresAt <= now) {
          await tx.updateAuthorizationRequest(existing.id, { status: "expired", decision: "block", reason: "authorization_request_expired", decidedAt: now });
          return resultFrom({ ...existing, status: "expired", decision: "block", reason: "authorization_request_expired", decidedAt: now });
        }
        return resultFrom(existing);
      }
      if (await tx.findRequestByNonce(actorId, nonce)) throw new AuthorizationError("nonce_replayed");

      const actor = await tx.getActor(actorId);
      const effectivePolicy = policy ?? { ...UNKNOWN_POLICY, engine, action };
      const requestId = this.nextId();
      let status: AuthorizationRequestRecord["status"] = "pending";
      let decision: AuthorizationRequestRecord["decision"] = "block";
      let reason = "denied_by_default";
      let grantId: string | null = null;
      let approvalsRequired = effectivePolicy.approvalsRequired;
      let approvalsReceived = 0;

      if (!policy) {
        status = "denied";
        reason = "unknown_action_denied";
        approvalsRequired = 0;
      } else if (!actor || actor.status !== "active") {
        status = "denied";
        reason = "actor_unavailable_or_inactive";
        approvalsRequired = 0;
      } else if (policy.risk === "real_effect") {
        status = "denied";
        reason = "real_effects_disabled";
        approvalsRequired = 0;
      } else if (policy.risk === "read") {
        if (!roleHasPermission(actor.role, "aee:read")) {
          status = "denied";
          reason = "read_permission_denied";
          approvalsRequired = 0;
        } else {
          status = "approved";
          decision = "allow";
          reason = "read_permission_allowed";
          approvalsRequired = 0;
        }
      } else {
        const grant = await tx.findValidGrant({
          actorId,
          permission: policy.permission,
          resourceType,
          resourceId,
          at: now,
        });
        decision = "approval_required";
        if (grant) {
          grantId = grant.id;
          reason = policy.risk === "sensitive"
            ? "two_human_approvals_and_scoped_grant_required"
            : "human_approval_and_scoped_grant_required";
        } else {
          reason = "scoped_temporary_grant_required";
        }
      }

      const record: AuthorizationRequestRecord = {
        id: requestId,
        actorId,
        engine,
        action,
        permission: effectivePolicy.permission,
        risk: effectivePolicy.risk,
        resourceType,
        resourceId,
        payloadHash,
        nonce,
        idempotencyKey,
        requestHash,
        status,
        decision,
        reason,
        approvalsRequired,
        approvalsReceived,
        grantId,
        createdAt: now,
        expiresAt: new Date(now.getTime() + this.requestTtlMs),
        decidedAt: status === "approved" || status === "denied" ? now : null,
        consumedAt: null,
        meta: { policy: policySnapshot(effectivePolicy) },
      };
      await tx.insertAuthorizationRequest(record);
      await appendDecision(tx, {
        requestId,
        actorId,
        action: `${engine}:${action}`,
        decision,
        reason,
        policy: policySnapshot(effectivePolicy),
        now,
        nextId: this.nextId,
      });
      return resultFrom(record);
    });
  }

  async approve(input: ApprovalInput): Promise<AuthorizationResult> {
    const requestId = requiredString(input.requestId, "request_id", 1, 200);
    const approverId = requiredString(input.approverId, "approver_id", 1, 200);
    const nonce = requiredString(input.nonce, "nonce", 8, 200);
    const comment = input.comment === undefined ? null : requiredString(input.comment, "comment", 1, 500);
    if (input.decision !== "approve" && input.decision !== "reject") throw new AuthorizationError("invalid_request");
    const now = this.now();

    try {
      return await this.store.transaction(async (tx) => {
        const request = await tx.getAuthorizationRequest(requestId);
        if (!request) throw new AuthorizationError("request_not_found");
        if (request.actorId === approverId) throw new AuthorizationError("approval_not_allowed");
        if (request.status === "pending" && request.expiresAt <= now) {
          await tx.updateAuthorizationRequest(request.id, { status: "expired", decision: "block", reason: "authorization_request_expired", decidedAt: now });
          const expired = await tx.getAuthorizationRequest(requestId);
          if (!expired) throw new AuthorizationError("request_not_found");
          return resultFrom(expired);
        }
        const existing = await tx.getApproval(requestId, approverId);
        if (existing) {
          const current = await tx.getAuthorizationRequest(requestId);
          if (!current) throw new AuthorizationError("request_not_found");
          return resultFrom(current);
        }
        if (request.status !== "pending") {
          throw new AuthorizationError("request_not_pending");
        }
        const approver = await tx.getActor(approverId);
        if (!approver || approver.status !== "active" || !roleHasPermission(approver.role, "aee:approve")) {
          throw new AuthorizationError("approval_not_allowed");
        }
        const nonceInserted = await tx.insertReplayNonce({
          id: this.nextId(),
          actorId: approverId,
          scope: "authorization_approval",
          nonce,
          createdAt: now,
          expiresAt: new Date(now.getTime() + this.requestTtlMs),
        });
        if (!nonceInserted) throw new AuthorizationError("nonce_replayed");

        await tx.insertApproval({
          id: this.nextId(),
          requestId,
          approverId,
          decision: input.decision,
          nonce,
          comment,
          createdAt: now,
          expiresAt: new Date(now.getTime() + this.approvalTtlMs),
        });

        if (input.decision === "reject") {
          await tx.updateAuthorizationRequest(request.id, {
            status: "denied", decision: "block", reason: "approval_rejected", decidedAt: now,
          });
          await appendDecision(tx, {
            requestId, actorId: approverId, action: `${request.engine}:${request.action}`,
            decision: "block", reason: "approval_rejected", policy: { approverId }, now, nextId: this.nextId,
          });
          const updated = await tx.getAuthorizationRequest(requestId);
          return resultFrom(updated!);
        }

        const approvals = await tx.countApprovals(requestId, now);
        if (approvals < request.approvalsRequired) {
          await tx.updateAuthorizationRequest(request.id, {
            approvalsReceived: approvals,
            reason: "awaiting_additional_approval",
          });
          await appendDecision(tx, {
            requestId, actorId: approverId, action: `${request.engine}:${request.action}`,
            decision: "approval_required", reason: "approval_recorded", policy: { approvalsReceived: approvals }, now, nextId: this.nextId,
          });
          const updated = await tx.getAuthorizationRequest(requestId);
          return resultFrom(updated!);
        }

        const grant = request.grantId ? await tx.getGrant(request.grantId) : null;
        const consumed = grant ? await tx.consumeGrant(grant.id, now) : false;
        if (!consumed) {
          await tx.updateAuthorizationRequest(request.id, {
            approvalsReceived: approvals,
            status: "pending",
            decision: "approval_required",
            reason: "scoped_grant_unavailable_or_exhausted",
          });
          await appendDecision(tx, {
            requestId, actorId: approverId, action: `${request.engine}:${request.action}`,
            decision: "approval_required", reason: "scoped_grant_unavailable_or_exhausted", policy: { grantId: request.grantId }, now, nextId: this.nextId,
          });
          const updated = await tx.getAuthorizationRequest(requestId);
          return resultFrom(updated!);
        }

        await tx.updateAuthorizationRequest(request.id, {
          status: "approved",
          decision: "allow",
          reason: "human_approval_and_scoped_grant_satisfied",
          approvalsReceived: approvals,
          decidedAt: now,
        });
        await appendDecision(tx, {
          requestId, actorId: approverId, action: `${request.engine}:${request.action}`,
          decision: "allow", reason: "human_approval_and_scoped_grant_satisfied", policy: { grantId: grant?.id ?? null, approvals }, now, nextId: this.nextId,
        });
        const updated = await tx.getAuthorizationRequest(requestId);
        return resultFrom(updated!);
      });
    } catch (error) {
      if ((error as { code?: string }).code === "unique_violation") {
        const current = await this.store.transaction((tx) => tx.getAuthorizationRequest(requestId));
        if (current) return resultFrom(current);
        throw new AuthorizationError("approval_conflict");
      }
      throw error;
    }
  }

  async grant(input: GrantInput): Promise<AuthorizationGrantRecord> {
    const grantedBy = requiredString(input.grantedBy, "granted_by", 1, 200);
    const actorId = requiredString(input.actorId, "actor_id", 1, 200);
    const permission = requiredString(input.permission, "permission", 8, 120);
    const resourceType = requiredString(input.resource?.type, "resource_type", 1, 120);
    const resourceId = requiredString(input.resource?.id, "resource_id", 1, 200);
    const reason = requiredString(input.reason, "reason", 3, 500);
    const nonce = requiredString(input.nonce, "nonce", 8, 200);
    const idempotencyKey = requiredString(input.idempotencyKey, "idempotency_key", 8, 200);
    if (!/^aee:[a-z_]+:[a-z_]+$/.test(permission) || ["aee:grant", "aee:approve", "aee:audit", "aee:read"].includes(permission)) {
      throw new AuthorizationError("grant_not_allowed");
    }
    if (!Number.isSafeInteger(input.maxUses) || input.maxUses < 1 || input.maxUses > 100) {
      throw new AuthorizationError("invalid_request");
    }
    const now = this.now();
    if (!Number.isSafeInteger(input.expiresInMs) || input.expiresInMs < 1 || input.expiresInMs > this.maxGrantTtlMs) {
      throw new AuthorizationError("invalid_request");
    }
    const expiresAt = new Date(now.getTime() + input.expiresInMs);

    return this.store.transaction(async (tx) => {
      const existing = await tx.findGrantByIdempotency(grantedBy, idempotencyKey);
      if (existing) {
        const originalTtlMs = existing.expiresAt.getTime() - existing.createdAt.getTime();
        if (
          existing.actorId !== actorId ||
          existing.permission !== permission ||
          existing.resourceType !== resourceType ||
          existing.resourceId !== resourceId ||
          existing.maxUses !== input.maxUses ||
          originalTtlMs !== input.expiresInMs ||
          existing.reason !== reason
        ) {
          throw new AuthorizationError("idempotency_conflict");
        }
        return existing;
      }
      const granter = await tx.getActor(grantedBy);
      if (!granter || granter.status !== "active" || !roleHasPermission(granter.role, "aee:grant")) {
        throw new AuthorizationError("grant_not_allowed");
      }
      const target = await tx.getActor(actorId);
      if (!target || target.status !== "active") throw new AuthorizationError("actor_not_found");
      const nonceInserted = await tx.insertReplayNonce({
        id: this.nextId(), actorId: grantedBy, scope: "authorization_grant", nonce,
        createdAt: now, expiresAt,
      });
      if (!nonceInserted) throw new AuthorizationError("nonce_replayed");
      const grant: AuthorizationGrantRecord = {
        id: this.nextId(),
        actorId,
        permission,
        resourceType,
        resourceId,
        grantedBy,
        reason,
        idempotencyKey,
        maxUses: input.maxUses,
        usedCount: 0,
        validFrom: now,
        expiresAt,
        revokedAt: null,
        revokedBy: null,
        revokedReason: null,
        createdAt: now,
      };
      await tx.insertGrant(grant);
      await appendDecision(tx, {
        requestId: grant.id, actorId: grantedBy, action: "authorization:grant",
        decision: "allow", reason: "temporary_scoped_grant_created",
        policy: { actorId, permission, resourceType, resourceId, maxUses: grant.maxUses, expiresAt: expiresAt.toISOString() },
        now, nextId: this.nextId,
      });
      return grant;
    });
  }

  async revokeGrant(input: RevokeGrantInput): Promise<{ revoked: boolean; grantId: string; reason: string }> {
    const actorId = requiredString(input.actorId, "actor_id", 1, 200);
    const grantId = requiredString(input.grantId, "grant_id", 1, 200);
    const reason = requiredString(input.reason, "reason", 3, 500);
    const nonce = requiredString(input.nonce, "nonce", 8, 200);
    const now = this.now();
    return this.store.transaction(async (tx) => {
      const actor = await tx.getActor(actorId);
      if (!actor || actor.status !== "active" || !roleHasPermission(actor.role, "aee:grant")) {
        throw new AuthorizationError("grant_not_allowed");
      }
      const grant = await tx.getGrant(grantId);
      if (!grant) throw new AuthorizationError("grant_not_found");
      if (grant.revokedAt) return { revoked: false, grantId, reason: "already_revoked" };
      const nonceInserted = await tx.insertReplayNonce({
        id: this.nextId(), actorId, scope: "authorization_revoke", nonce,
        createdAt: now, expiresAt: new Date(now.getTime() + this.requestTtlMs),
      });
      if (!nonceInserted) throw new AuthorizationError("nonce_replayed");
      const revoked = await tx.revokeGrant({ id: grantId, actorId, reason, at: now });
      await appendDecision(tx, {
        requestId: grantId, actorId, action: "authorization:revoke_grant",
        decision: revoked ? "allow" : "block", reason: revoked ? "grant_revoked" : "grant_already_revoked",
        policy: { grantId, reason }, now, nextId: this.nextId,
      });
      return { revoked, grantId, reason: revoked ? "grant_revoked" : "grant_already_revoked" };
    });
  }

  private async consumeWithinTransaction(
    tx: GovernanceTransaction,
    input: ConsumeInput,
  ): Promise<{ consumed: boolean; requestId: string; reason: string }> {
    const requestId = requiredString(input.requestId, "request_id", 1, 200);
    const actorId = requiredString(input.actorId, "actor_id", 1, 200);
    const nonce = requiredString(input.nonce, "nonce", 8, 200);
    const now = this.now();
    const request = await tx.getAuthorizationRequest(requestId);
    if (!request) throw new AuthorizationError("request_not_found");
    if (request.actorId !== actorId) throw new AuthorizationError("permission_denied");
    if (request.status === "consumed") {
      return input.allowConsumedReplay
        ? { consumed: true, requestId, reason: "already_consumed_idempotent_scope" }
        : { consumed: false, requestId, reason: "already_consumed" };
    }
    if (request.status !== "approved" || request.decision !== "allow") {
      throw new AuthorizationError("request_not_pending");
    }
    if (request.expiresAt <= now) {
      await tx.updateAuthorizationRequest(request.id, { status: "expired", decision: "block", reason: "authorization_request_expired", decidedAt: now });
      return { consumed: false, requestId, reason: "authorization_request_expired" };
    }
    const nonceInserted = await tx.insertReplayNonce({
      id: this.nextId(), actorId, scope: "authorization_consume", nonce,
      createdAt: now, expiresAt: new Date(now.getTime() + this.requestTtlMs),
    });
    if (!nonceInserted) throw new AuthorizationError("nonce_replayed");
    const consumed = await tx.consumeAuthorizationRequest(request.id, now);
    await appendDecision(tx, {
      requestId: request.id, actorId, action: `${request.engine}:${request.action}`,
      decision: consumed ? "allow" : "block", reason: consumed ? "authorization_consumed" : "authorization_already_consumed",
      policy: { requestHash: request.requestHash }, now, nextId: this.nextId,
    });
    return { consumed, requestId, reason: consumed ? "authorization_consumed" : "authorization_already_consumed" };
  }

  /**
   * Consume an already scope-bound authorization inside a caller-owned
   * GovernanceTransaction. The caller is responsible for committing or
   * rolling back every related domain write on that same physical transaction.
   */
  async consumeForActionInTransaction(
    tx: GovernanceTransaction,
    input: ConsumeInput & {
      engine: GovernanceEngineId;
      action: string;
      resource: ResourceScope;
      payload?: Record<string, unknown>;
      allowConsumedReplay?: boolean;
    },
  ): Promise<{ consumed: boolean; requestId: string; reason: string }> {
    const requestId = requiredString(input.requestId, "request_id", 1, 200);
    const actorId = requiredString(input.actorId, "actor_id", 1, 200);
    const engine = requiredString(input.engine, "engine", 1, 40);
    const action = normalizeAction(requiredString(input.action, "action", 2, 120));
    const resourceType = requiredString(input.resource?.type, "resource_type", 1, 120);
    const resourceId = requiredString(input.resource?.id, "resource_id", 1, 200);
    const payloadHash = hashCanonical(input.payload ?? {});
      const request = await tx.getAuthorizationRequest(requestId);
      if (!request) throw new AuthorizationError("request_not_found");
      if (request.actorId !== actorId) throw new AuthorizationError("permission_denied");
      if (
        request.engine !== engine ||
        request.action !== action ||
        request.resourceType !== resourceType ||
        request.resourceId !== resourceId ||
        request.payloadHash !== payloadHash
      ) throw new AuthorizationError("scope_denied");
      // Scope validation and one-time consumption share the same governance
      // transaction, preventing a request from changing between those steps.
      return this.consumeWithinTransaction(tx, {
        requestId, actorId, nonce: input.nonce, allowConsumedReplay: input.allowConsumedReplay,
      });
  }

  async consumeForAction(input: ConsumeInput & {
    engine: GovernanceEngineId;
    action: string;
    resource: ResourceScope;
    payload?: Record<string, unknown>;
    allowConsumedReplay?: boolean;
  }): Promise<{ consumed: boolean; requestId: string; reason: string }> {
    return this.store.transaction((tx) => this.consumeForActionInTransaction(tx, input));
  }

  async consume(input: ConsumeInput): Promise<{ consumed: boolean; requestId: string; reason: string }> {
    return this.store.transaction((tx) => this.consumeWithinTransaction(tx, input));
  }

  async releaseConsumed(input: ReleaseConsumedInput): Promise<{ released: boolean; requestId: string; reason: string }> {
    const requestId = requiredString(input.requestId, "request_id", 1, 200);
    const actorId = requiredString(input.actorId, "actor_id", 1, 200);
    const reason = input.reason === undefined
      ? "protected_operation_failed"
      : requiredString(input.reason, "reason", 3, 500);
    const now = this.now();
    return this.store.transaction(async (tx) => {
      const request = await tx.getAuthorizationRequest(requestId);
      if (!request) throw new AuthorizationError("request_not_found");
      if (request.actorId !== actorId) throw new AuthorizationError("permission_denied");
      if (request.status !== "consumed") {
        return { released: false, requestId, reason: "not_consumed" };
      }
      if (!request.consumedAt
        || now.getTime() - request.consumedAt.getTime() > this.releaseWindowMs) {
        return { released: false, requestId, reason: "release_window_expired" };
      }
      const released = await tx.releaseConsumedAuthorizationRequest(request.id);
      await appendDecision(tx, {
        requestId: request.id,
        actorId,
        action: `${request.engine}:${request.action}`,
        decision: released ? "allow" : "block",
        reason: released ? "authorization_consumption_released" : "authorization_release_conflict",
        policy: { requestHash: request.requestHash, reason },
        now,
        nextId: this.nextId,
      });
      return {
        released,
        requestId,
        reason: released ? "authorization_consumption_released" : "authorization_release_conflict",
      };
    });
  }

  async listDecisions(limit = 100): Promise<AuthorizationDecisionRecord[]> {
    return this.store.transaction((tx) => tx.listDecisions(limit));
  }

  async verifyDecisionChain(batchSize = 1000): Promise<{ valid: boolean; checked: number; brokenAt: string | null }> {
    if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 1000) {
      throw new AuthorizationError("invalid_request");
    }
    // Read every page inside one transaction so concurrent appends cannot shift
    // offsets and produce a false chain failure or an incomplete verification.
    const records = await this.store.transaction(async (tx) => {
      // Acquire the same transaction-scoped lock used by decision-chain appends.
      // PostgreSQL READ COMMITTED takes a fresh snapshot per page query, so the
      // lock is required to prevent concurrent appends shifting OFFSET pages.
      await tx.getLastDecisionHash();
      const all: AuthorizationDecisionRecord[] = [];
      let offset = 0;
      while (true) {
        const page = await tx.listDecisions(batchSize, offset);
        all.push(...page);
        if (page.length < batchSize) break;
        offset += page.length;
      }
      return all;
    });
    const byPrevious = new Map<string | null, AuthorizationDecisionRecord>();
    for (const record of records) {
      if (byPrevious.has(record.previousHash)) {
        return { valid: false, checked: records.length, brokenAt: record.id };
      }
      byPrevious.set(record.previousHash, record);
    }
    let current = byPrevious.get(null);
    let checked = 0;
    while (current) {
      const expected = hashCanonical({
        id: current.id,
        requestId: current.requestId,
        actorId: current.actorId,
        action: current.action,
        decision: current.decision,
        reason: current.reason,
        policy: current.policy,
        previousHash: current.previousHash,
        createdAt: current.createdAt.toISOString(),
      });
      if (current.entryHash !== expected) {
        return { valid: false, checked, brokenAt: current.id };
      }
      checked += 1;
      current = byPrevious.get(current.entryHash);
    }
    return { valid: checked === records.length, checked, brokenAt: checked === records.length ? null : "chain_incomplete" };
  }
}

export function authorizationFingerprint(result: AuthorizationResult): string {
  return sha256Hex(canonicalJson({
    requestId: result.requestId,
    actorId: result.actorId,
    engine: result.engine,
    action: result.action,
    permission: result.permission,
    resource: result.resource,
    requestHash: result.requestHash,
    decision: result.decision,
    status: result.status,
  }));
}

// Compile-time guarantee that every engine has at least one registered action.
const engines: GovernanceEngineId[] = ["atomic_core", "memory", "learning", "research", "optimization", "training", "experiment", "evaluation", "evolution", "recovery"];
for (const engine of engines) {
  if (!listActionPolicies().some((entry) => entry.engine === engine)) {
    throw new Error(`authorization_policy_missing_engine:${engine}`);
  }
}
