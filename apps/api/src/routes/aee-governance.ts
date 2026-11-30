import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod/v3";
import { AuthorizationError, AuthorizationService, CycleError, CycleService, EvidenceError, EvidenceService, hashCanonical } from "@axyron/aee";
import { GovernanceStoreError } from "@axyron/db";
import type { Authed } from "../middleware/auth.ts";
import { requireAdmin, requireAuth } from "../middleware/auth.ts";
import { getAeeUnitOfWorkFactory, getGovernanceStore } from "../lib/state.ts";
import { jsonErrorResponse, readJsonBodySafe } from "../lib/safe-json.ts";

export const aeeGovernance = new Hono<Authed>();
aeeGovernance.use("*", requireAuth, requireAdmin);

const resourceSchema = z.object({ type: z.string().min(1).max(120), id: z.string().min(1).max(200) });
const engineSchema = z.enum(["atomic_core", "memory", "learning", "research", "optimization", "training", "experiment", "evaluation", "evolution", "recovery"]);

function createMemoryContentHash(payload: unknown): string {
  return hashCanonical(payload);
}

function governanceError(c: any, error: unknown) {
  if (error instanceof AuthorizationError) {
    const status = error.code === "permission_denied" || error.code === "actor_not_found" || error.code === "approval_not_allowed" || error.code === "grant_not_allowed" || error.code === "scope_denied" ? 403
      : error.code === "request_not_found" || error.code === "grant_not_found" ? 404
      : error.code === "request_expired" ? 409
      : error.code === "nonce_replayed" || error.code === "idempotency_conflict" || error.code === "approval_conflict" || error.code === "request_not_pending" ? 409
      : 400;
    return c.json({ ok: false, error: error.code }, status);
  }
  if (error instanceof EvidenceError) {
    const status = error.code === "evidence_not_found" ? 404
      : error.code === "verification_not_found" || error.code === "verification_conflict" || error.code === "attestation_reused" ? 409
      : error.code === "identity_unverified" || error.code === "attestation_required" || error.code === "attestation_invalid" ? 422
      : error.code === "independent_verification_required" ? 403
      : 400;
    return c.json({ ok: false, error: error.code }, status);
  }
  if (error instanceof CycleError) {
    const status = error.code === "cycle_not_found" ? 404
      : error.code === "actor_not_allowed" ? 403
      : error.code === "idempotency_conflict" || error.code === "invalid_transition" || error.code === "cycle_terminal" || error.code === "cycle_paused" || error.code === "cycle_canceled" || error.code === "cycle_timeout" || error.code === "cycle_budget_exhausted" || error.code === "cycle_concurrency_conflict" || error.code === "authorization_not_consumed" || error.code === "evidence_verification_required" ? 409
      : 400;
    return c.json({ ok: false, error: error.code }, status);
  }
  if (error instanceof GovernanceStoreError) {
    const status = error.code === "unique_violation" ? 409 : 503;
    return c.json({ ok: false, error: error.code === "unique_violation" ? "governance_conflict" : "governance_store_unavailable" }, status);
  }
  if (error instanceof z.ZodError) {
    return c.json({ ok: false, error: "invalid_request", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  }
  if (error instanceof Error && /not_initialized|closing|unavailable/i.test(error.message)) {
    return c.json({ ok: false, error: "governance_store_unavailable", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
  }
  return c.json({ ok: false, error: "internal_error", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 500);
}

async function services() {
  const store = await getGovernanceStore();
  const authorization = new AuthorizationService(store);
  const evidence = new EvidenceService(store);
  const cycle = new CycleService(store, { authorization, evidence });
  return { store, authorization, evidence, cycle };
}

aeeGovernance.get("/memory", async (c) => {
  try {
    const namespace = c.req.query("namespace");
    const kind = c.req.query("kind");
    const keyPrefix = c.req.query("keyPrefix");
    const limitRaw = c.req.query("limit");
    const limit = limitRaw === undefined ? 50 : Number(limitRaw);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
      return c.json({ ok: false, error: "invalid_request" }, 400);
    }
    const factory = getAeeUnitOfWorkFactory();
    const page = await factory.withTransaction((uow) => uow.memory.list({
      namespace: namespace && namespace.length ? namespace : undefined,
      kind: kind && kind.length ? kind : undefined,
      keyPrefix: keyPrefix && keyPrefix.length ? keyPrefix : undefined,
      limit,
      cursor: c.req.query("cursor"),
    }));
    return c.json({ ok: true, ...page });
  } catch (error) {
    return governanceError(c, error);
  }
});

aeeGovernance.get("/memory/:namespace/:kind/:key/integrity", async (c) => {
  try {
    const namespace = c.req.param("namespace");
    const kind = c.req.param("kind");
    const key = c.req.param("key");
    const factory = getAeeUnitOfWorkFactory();
    const result = await factory.withTransaction(async (uow) => {
      const current = await uow.memory.getCurrent({ namespace, kind, key });
      if (!current) return { found: false as const };
      const maxVersions = 1000;
      if (current.version > maxVersions) {
        return {
          found: true as const,
          status: "incomplete" as const,
          verified: false,
          checkedVersions: 0,
          totalVersions: current.version,
          reason: "memory_history_exceeds_verification_limit",
          currentVersion: current.version,
        };
      }
      const issues: Array<{ version: number; code: string }> = [];
      let previous: Awaited<ReturnType<typeof uow.memory.getVersion>> = null;
      let checkedVersions = 0;
      for (let version = 1; version <= current.version; version++) {
        const record = await uow.memory.getVersion({ namespace, kind, key, version });
        if (!record) {
          issues.push({ version, code: "version_missing" });
          previous = null;
          continue;
        }
        checkedVersions++;
        if (version === 1 && record.parentId !== null) {
          issues.push({ version, code: "unexpected_parent" });
        } else if (version > 1 && (!previous || record.parentId !== previous.id)) {
          issues.push({ version, code: "parent_link_mismatch" });
        }
        if (record.contentHash !== createMemoryContentHash(record.payload)) {
          issues.push({ version, code: "content_hash_mismatch" });
        }
        previous = record;
      }
      return {
        found: true as const,
        status: issues.length === 0 ? "verified" as const : "integrity_error" as const,
        verified: issues.length === 0 && checkedVersions === current.version,
        checkedVersions,
        totalVersions: current.version,
        currentVersion: current.version,
        issues,
      };
    });
    if (!result.found) return c.json({ ok: false, error: "memory_not_found" }, 404);
    return c.json({ ok: true, integrity: result });
  } catch (error) {
    return governanceError(c, error);
  }
});

aeeGovernance.get("/memory/:namespace/:kind/:key", async (c) => {
  try {
    const namespace = c.req.param("namespace");
    const kind = c.req.param("kind");
    const key = c.req.param("key");
    const factory = getAeeUnitOfWorkFactory();
    const memory = await factory.withTransaction((uow) => uow.memory.getCurrent({ namespace, kind, key }));
    return memory
      ? c.json({ ok: true, memory })
      : c.json({ ok: false, error: "memory_not_found" }, 404);
  } catch (error) {
    return governanceError(c, error);
  }
});

aeeGovernance.get("/memory/:namespace/:kind/:key/versions/:version", async (c) => {
  try {
    const namespace = c.req.param("namespace");
    const kind = c.req.param("kind");
    const key = c.req.param("key");
    const version = Number(c.req.param("version"));
    if (!Number.isSafeInteger(version) || version < 1 || version > 1000000) {
      return c.json({ ok: false, error: "invalid_request" }, 400);
    }
    const factory = getAeeUnitOfWorkFactory();
    const memory = await factory.withTransaction((uow) => uow.memory.getVersion({
      namespace, kind, key, version,
    }));
    return memory
      ? c.json({ ok: true, memory })
      : c.json({ ok: false, error: "memory_version_not_found" }, 404);
  } catch (error) {
    return governanceError(c, error);
  }
});

aeeGovernance.post("/memory", async (c) => {
  try {
    const user = c.get("user") as any;
    const bodyRes = await readJsonBodySafe(c);
    if (!bodyRes.ok) {
      return bodyRes.error === "payload_too_large"
        ? jsonErrorResponse(c, bodyRes.error)
        : c.json({ ok: false, error: "invalid_request" }, 400);
    }
    const body = z.object({
      namespace: z.string().min(1).max(120),
      kind: z.string().min(1).max(120),
      key: z.string().min(1).max(200),
      payload: z.record(z.unknown()),
      tags: z.array(z.string().min(1).max(80)).max(32).default([]),
      source: z.string().min(1).max(200).optional().nullable(),
      expectedPreviousVersion: z.number().int().min(0).max(1000000).optional().nullable(),
      authorizationRequestId: z.string().min(1).max(200),
      authorizationNonce: z.string().min(8).max(200),
    }).strict().parse(bodyRes.data);

    const mutationPayload = {
      namespace: body.namespace,
      kind: body.kind,
      key: body.key,
      payload: body.payload,
      tags: body.tags,
      source: body.source ?? null,
      expectedPreviousVersion: body.expectedPreviousVersion ?? null,
    };
    const encoded = JSON.stringify(body.payload);
    if (encoded === undefined || Buffer.byteLength(encoded, "utf8") > 262144) {
      return c.json({ ok: false, error: "memory_payload_too_large" }, 413);
    }

    const { authorization } = await services();
    const consumed = await authorization.consumeForAction({
      requestId: body.authorizationRequestId,
      actorId: String(user.id),
      nonce: body.authorizationNonce,
      engine: "memory",
      action: "memory_write",
      resource: { type: "aee_memory", id: `${body.namespace}:${body.kind}:${body.key}` },
      payload: mutationPayload,
    });
    if (!consumed.consumed) throw new AuthorizationError("request_not_pending");

    try {
      const factory = getAeeUnitOfWorkFactory();
      const memory = await factory.withTransaction((uow) => uow.memory.createNextVersion({
        id: randomUUID(),
        namespace: body.namespace,
        kind: body.kind,
        key: body.key,
        parentId: null,
        contentHash: createMemoryContentHash(body.payload),
        payload: body.payload,
        tags: body.tags,
        source: body.source ?? null,
        createdBy: String(user.id),
        createdAt: new Date(),
        expectedPreviousVersion: body.expectedPreviousVersion,
      }));
      return c.json({ ok: true, memory }, 201);
    } catch (writeError) {
      // Governance and memory currently use separate transaction adapters.
      // Release the short-lived consumption so a failed/conflicting write can
      // be retried with a fresh request, but never hide a failed release.
      try {
        const released = await authorization.releaseConsumed({
          requestId: body.authorizationRequestId,
          actorId: String(user.id),
          reason: "aee_memory_persistence_failed",
        });
        if (!released.released) {
          throw new Error(`authorization_release_${released.reason}`);
        }
      } catch (releaseError) {
        throw new Error("aee_memory_write_failed_and_authorization_release_failed", {
          cause: releaseError,
        });
      }
      throw writeError;
    }
  } catch (error) {
    return governanceError(c, error);
  }
});

aeeGovernance.get("/policies", async (c) => {
  try {
    return c.json({ ok: true, policies: AuthorizationService.listPolicies() });
  } catch (error) {
    return governanceError(c, error);
  }
});

aeeGovernance.post("/authorize", async (c) => {
  try {
    const user = c.get("user") as any;
    const bodyRes = await readJsonBodySafe(c);
    if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_request", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
    const body = z.object({
      engine: engineSchema,
      action: z.string().min(2).max(120),
      resource: resourceSchema,
      payload: z.record(z.unknown()).optional(),
      nonce: z.string().min(8).max(200),
      idempotencyKey: z.string().min(8).max(200),
    }).parse(bodyRes.data);
    const { authorization } = await services();
    const result = await authorization.authorize({
      actorId: String(user.id),
      engine: body.engine,
      action: body.action,
      resource: body.resource,
      payload: body.payload,
      nonce: body.nonce,
      idempotencyKey: body.idempotencyKey,
    });
    return c.json({ ok: true, authorization: result });
  } catch (error) {
    return governanceError(c, error);
  }
});

aeeGovernance.post("/approve", async (c) => {
  try {
    const user = c.get("user") as any;
    const bodyRes = await readJsonBodySafe(c);
    if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_request", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
    const body = z.object({
      requestId: z.string().min(1).max(200),
      nonce: z.string().min(8).max(200),
      decision: z.enum(["approve", "reject"]),
      comment: z.string().min(1).max(500).optional(),
    }).parse(bodyRes.data);
    const { authorization } = await services();
    const result = await authorization.approve({
      requestId: body.requestId,
      approverId: String(user.id),
      nonce: body.nonce,
      decision: body.decision,
      comment: body.comment,
    });
    return c.json({ ok: true, authorization: result });
  } catch (error) {
    return governanceError(c, error);
  }
});

aeeGovernance.post("/grants", async (c) => {
  try {
    const user = c.get("user") as any;
    const bodyRes = await readJsonBodySafe(c);
    if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_request", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
    const body = z.object({
      actorId: z.string().min(1).max(200),
      permission: z.string().min(8).max(120),
      resource: resourceSchema,
      maxUses: z.number().int().min(1).max(100),
      expiresInMs: z.number().int().min(1),
      reason: z.string().min(3).max(500),
      nonce: z.string().min(8).max(200),
      idempotencyKey: z.string().min(8).max(200),
    }).parse(bodyRes.data);
    const { authorization } = await services();
    const grant = await authorization.grant({
      grantedBy: String(user.id),
      actorId: body.actorId,
      permission: body.permission,
      resource: body.resource,
      maxUses: body.maxUses,
      expiresInMs: body.expiresInMs,
      reason: body.reason,
      nonce: body.nonce,
      idempotencyKey: body.idempotencyKey,
    });
    return c.json({ ok: true, grant });
  } catch (error) {
    return governanceError(c, error);
  }
});

aeeGovernance.post("/grants/:id/revoke", async (c) => {
  const id = c.req.param('id');
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(id)) return c.json({ ok: false, error: 'invalid_input', ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  try {
    const user = c.get("user") as any;
    const bodyRes = await readJsonBodySafe(c);
    if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_request", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
    const body = z.object({
      reason: z.string().min(3).max(500),
      nonce: z.string().min(8).max(200),
    }).parse(bodyRes.data);
    const { authorization } = await services();
    const result = await authorization.revokeGrant({
      actorId: String(user.id),
      grantId: c.req.param("id"),
      reason: body.reason,
      nonce: body.nonce,
    });
    return c.json({ ok: true, ...result });
  } catch (error) {
    return governanceError(c, error);
  }
});

aeeGovernance.post("/consume", async (c) => {
  try {
    const user = c.get("user") as any;
    const bodyRes = await readJsonBodySafe(c);
    if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_request", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
    const body = z.object({
      requestId: z.string().min(1).max(200),
      nonce: z.string().min(8).max(200),
    }).parse(bodyRes.data);
    const { authorization } = await services();
    const result = await authorization.consume({
      requestId: body.requestId,
      actorId: String(user.id),
      nonce: body.nonce,
    });
    return c.json({ ok: true, ...result });
  } catch (error) {
    return governanceError(c, error);
  }
});

aeeGovernance.get("/decisions", async (c) => {
  try {
    const limitRaw = c.req.query("limit");
    const limit = limitRaw === undefined ? 100 : Number(limitRaw);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
      return c.json({ ok: false, error: "invalid_request", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
    }
    const { authorization } = await services();
    const decisions = await authorization.listDecisions(limit);
    return c.json({ ok: true, decisions });
  } catch (error) {
    return governanceError(c, error);
  }
});

aeeGovernance.get("/decisions/verify", async (c) => {
  try {
    const { authorization } = await services();
    const chain = await authorization.verifyDecisionChain();
    return c.json({ ok: true, chain });
  } catch (error) {
    return governanceError(c, error);
  }
});

aeeGovernance.post("/evidence", async (c) => {
  try {
    const user = c.get("user") as any;
    const sessionId = String(c.get("sessionId") || "");
    const attestationSchema = z.object({
      origin: z.string().min(1).max(200),
      version: z.string().min(1).max(120),
      payload: z.record(z.unknown()).refine((v) => Object.keys(v).length > 0, "attestation_payload_required"),
      signature: z.string().min(16).max(4096).optional().nullable(),
    });
    const bodyRes = await readJsonBodySafe(c);
    if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_request", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
    const body = z.object({
      artifactId: z.string().min(1).max(200),
      artifactType: z.string().min(1).max(120),
      commitSha: z.string().length(40),
      artifactHash: z.string().length(64),
      fileHashes: z.record(z.string().length(64)).refine((v) => Object.keys(v).length > 0, "file_hashes_required"),
      // Declared metadata only: never treated as verified identity/provenance.
      declaredProvenance: z.record(z.unknown()).optional().nullable(),
      declaredExecutorIdentity: z.string().min(1).max(200).optional().nullable(),
      declaredGeneratedBy: z.string().min(1).max(200).optional().nullable(),
      environment: z.record(z.unknown()).refine((v) => Object.keys(v).length > 0, "environment_required"),
      command: z.string().min(1).max(2000),
      rawResult: z.record(z.unknown()).refine((v) => Object.keys(v).length > 0, "raw_result_required"),
      evidenceClass: z.enum(["unit", "integration", "production"]),
      attestation: attestationSchema.optional().nullable(),
      metadata: z.record(z.unknown()).optional().nullable(),
    }).strict().parse(bodyRes.data);
    const { evidence } = await services();
    const record = await evidence.create({
      ...body,
      declaredProvenance: body.declaredProvenance ?? null,
      declaredExecutorIdentity: body.declaredExecutorIdentity ?? null,
      declaredGeneratedBy: body.declaredGeneratedBy ?? null,
      attestation: body.attestation ?? null,
      metadata: body.metadata ?? null,
      createdByActorId: String(user.id),
      createdBySessionId: sessionId,
    });
    return c.json({ ok: true, evidence: record });
  } catch (error) {
    return governanceError(c, error);
  }
});

aeeGovernance.post("/evidence/:id/verify", async (c) => {
  const id = c.req.param('id');
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(id)) return c.json({ ok: false, error: 'invalid_input', ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  try {
    const user = c.get("user") as any;
    const sessionId = String(c.get("sessionId") || "");
    const bodyRes = await readJsonBodySafe(c);
    if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_request", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
    const body = z.object({
      targetArtifactId: z.string().min(1).max(200),
      targetCommitSha: z.string().length(40),
      minimumClass: z.enum(["unit", "integration", "production"]).optional(),
    }).strict().parse(bodyRes.data);
    const { evidence } = await services();
    const verification = await evidence.verify({
      evidenceId: c.req.param("id"),
      targetArtifactId: body.targetArtifactId,
      targetCommitSha: body.targetCommitSha,
      verifierActorId: String(user.id),
      verifierSessionId: sessionId,
      minimumClass: body.minimumClass,
    });
    return c.json({ ok: true, verification });
  } catch (error) {
    return governanceError(c, error);
  }
});

aeeGovernance.get("/evidence/:id/verifications", async (c) => {
  const id = c.req.param('id');
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(id)) return c.json({ ok: false, error: 'invalid_input', ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  try {
    const { evidence } = await services();
    const verifications = await evidence.listVerifications(id);
    return c.json({ ok: true, verifications });
  } catch (error) {
    return governanceError(c, error);
  }
});

aeeGovernance.post("/cycles", async (c) => {
  try {
    const user = c.get("user") as any;
    const bodyRes = await readJsonBodySafe(c);
    if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_request", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
    const body = z.object({
      correlationId: z.string().min(8).max(200).optional(),
      idempotencyKey: z.string().min(8).max(200),
      maxSteps: z.number().int().min(1).max(1000),
      maxCost: z.number().int().min(1).max(1000000),
      timeoutMs: z.number().int().min(1000).max(86400000),
      authorizationRequestId: z.string().min(1).max(200),
      authorizationNonce: z.string().min(8).max(200),
    }).strict().parse(bodyRes.data);
    const { cycle, authorization } = await services();
    const { authorizationRequestId, authorizationNonce, ...cycleInput } = body;
    await cycle.validateCreate({ actorId: String(user.id), ...cycleInput });
    const record = await cycle.create({
      actorId: String(user.id), ...cycleInput,
      authorizationRequestId, authorizationNonce,
    });
    return c.json({ ok: true, cycle: record });
  } catch (error) {
    return governanceError(c, error);
  }
});

aeeGovernance.get("/cycles/:id", async (c) => {
  const id = c.req.param('id');
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(id)) return c.json({ ok: false, error: 'invalid_input', ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  try {
    const { cycle } = await services();
    const record = await cycle.get(id);
    return c.json({ ok: true, ...record });
  } catch (error) {
    return governanceError(c, error);
  }
});

aeeGovernance.post("/cycles/:id/advance", async (c) => {
  const id = c.req.param('id');
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(id)) return c.json({ ok: false, error: 'invalid_input', ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  try {
    const user = c.get("user") as any;
    const bodyRes = await readJsonBodySafe(c);
    if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_request", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
    const body = z.object({
      action: z.string().min(2).max(120),
      stepKey: z.string().min(8).max(200),
      cost: z.number().int().min(0).max(10000).optional(),
      authorizationRequestId: z.string().min(1).max(200),
      authorizationNonce: z.string().min(8).max(200),
      evidenceId: z.string().min(1).max(200).optional(),
      artifactId: z.string().min(1).max(200).optional(),
      commitSha: z.string().length(40).optional(),
      minimumEvidenceClass: z.enum(["unit", "integration", "production"]).optional(),
    }).strict().parse(bodyRes.data);
    const { cycle } = await services();
    const { authorizationRequestId, authorizationNonce, ...advanceInput } = body;
    const result = await cycle.advance({
      cycleId: c.req.param("id"),
      actorId: String(user.id),
      ...advanceInput,
      cost: advanceInput.cost ?? 1,
      authorizationRequestId,
      authorizationNonce,
    });
    return c.json({ ok: true, ...result });
  } catch (error) {
    return governanceError(c, error);
  }
});

aeeGovernance.post("/cycles/:id/pause", async (c) => {
  const id = c.req.param('id');
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(id)) return c.json({ ok: false, error: 'invalid_input', ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  try {
    const user = c.get("user") as any;
    const bodyRes = await readJsonBodySafe(c);
    if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_request", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
    const body = z.object({
      reason: z.string().min(3).max(500),
      authorizationRequestId: z.string().min(1).max(200),
      authorizationNonce: z.string().min(8).max(200),
    }).strict().parse(bodyRes.data);
    const { cycle } = await services();
    const record = await cycle.pause({
      cycleId: c.req.param("id"), actorId: String(user.id), reason: body.reason,
      idempotencyKey: body.authorizationRequestId,
      authorizationRequestId: body.authorizationRequestId,
      authorizationNonce: body.authorizationNonce,
    });
    return c.json({ ok: true, cycle: record });
  } catch (error) {
    return governanceError(c, error);
  }
});

aeeGovernance.post("/cycles/:id/resume", async (c) => {
  const id = c.req.param('id');
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(id)) return c.json({ ok: false, error: 'invalid_input', ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  try {
    const user = c.get("user") as any;
    const bodyRes = await readJsonBodySafe(c);
    if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_request", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
    const body = z.object({
      reason: z.string().min(3).max(500),
      authorizationRequestId: z.string().min(1).max(200),
      authorizationNonce: z.string().min(8).max(200),
    }).strict().parse(bodyRes.data);
    const { cycle } = await services();
    const record = await cycle.resume({
      cycleId: c.req.param("id"), actorId: String(user.id), reason: body.reason,
      idempotencyKey: body.authorizationRequestId,
      authorizationRequestId: body.authorizationRequestId,
      authorizationNonce: body.authorizationNonce,
    });
    return c.json({ ok: true, cycle: record });
  } catch (error) {
    return governanceError(c, error);
  }
});

aeeGovernance.post("/cycles/:id/cancel", async (c) => {
  const id = c.req.param('id');
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(id)) return c.json({ ok: false, error: 'invalid_input', ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  try {
    const user = c.get("user") as any;
    const bodyRes = await readJsonBodySafe(c);
    if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_request", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
    const body = z.object({
      reason: z.string().min(3).max(500),
      authorizationRequestId: z.string().min(1).max(200),
      authorizationNonce: z.string().min(8).max(200),
    }).strict().parse(bodyRes.data);
    const { cycle } = await services();
    const record = await cycle.cancel({
      cycleId: c.req.param("id"), actorId: String(user.id), reason: body.reason,
      idempotencyKey: body.authorizationRequestId,
      authorizationRequestId: body.authorizationRequestId,
      authorizationNonce: body.authorizationNonce,
    });
    return c.json({ ok: true, cycle: record });
  } catch (error) {
    return governanceError(c, error);
  }
});
