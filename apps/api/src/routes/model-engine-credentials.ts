import { Hono } from "hono";
import { requireAuth, type Authed } from "../middleware/auth.ts";
import { readJsonBodySafe, jsonErrorResponse } from "../lib/safe-json.ts";
import { modelEngineByokEnabled, modelEngineEnabled } from "../lib/model-engine-flags.ts";
import {
  isModelEngineByokProviderAllowed,
  getModelEngineByokProviders,
} from "../lib/model-engine-providers.ts";
import {
  ModelEngineCredentialStoreError,
  createCredential,
  getActiveCredentialForUse,
  listCredentials,
  revokeCredential,
  rotateCredential,
  type ModelEngineCredentialStatus,
} from "../lib/model-engine-credentials-store.ts";

/**
 * BYOK credential endpoints for the AXYRON AI Model Engine.
 *
 * Contract highlights:
 * - Authentication first, then fail-closed feature gates (503).
 * - Only safe credential metadata is ever returned; secrets, ciphertext,
 *   nonces and auth tags never leave the store.
 * - Store error codes are mapped to stable HTTP statuses without revealing
 *   whether a credential belongs to another user.
 */
export const modelEngineCredentials = new Hono<Authed>();
modelEngineCredentials.use("*", requireAuth);
modelEngineCredentials.use("*", async (c, next) => {
  if (!modelEngineEnabled()) return error(c, 503, "model_engine_disabled");
  if (!modelEngineByokEnabled()) return error(c, 503, "byok_disabled");
  await next();
});

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
const PROVIDER_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const LABEL_MAX = 80;
const SECRET_MAX = 8192;

function rid(c: any): string | undefined {
  return c.res.headers.get("x-request-id") || undefined;
}

function error(c: any, status: number, code: string, extra: Record<string, unknown> = {}) {
  return c.json({ ok: false, error: code, ...extra, ...(rid(c) ? { requestId: rid(c) } : {}) }, status);
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function validIdempotencyKey(value: string | undefined): string | null {
  const key = typeof value === "string" ? value.trim() : "";
  return IDEMPOTENCY_KEY_PATTERN.test(key) ? key : null;
}

/**
 * Map a store/flag error to a stable HTTP response. Unknown errors collapse to
 * a generic 503 so internal messages never leak to clients.
 */
function storeError(c: any, cause: unknown) {
  const code = cause instanceof ModelEngineCredentialStoreError
    ? cause.code
    : cause instanceof Error && (
      cause.message === "model_engine_credentials_key_not_configured" ||
      cause.message === "model_engine_credentials_key_invalid" ||
      cause.message === "credential_database_unavailable"
    )
      ? cause.message
      : "credential_store_unavailable";

  if (code.startsWith("invalid_credential_")) return error(c, 400, code);
  if (code === "credential_not_available") return error(c, 404, code);
  if (
    code === "credential_already_exists_for_provider" ||
    code === "idempotency_key_reused_with_different_request" ||
    code === "credential_revoked_replay"
  ) {
    return error(c, 409, code);
  }
  if (
    code === "model_engine_credentials_key_not_configured" ||
    code === "model_engine_credentials_key_invalid" ||
    code === "credential_database_unavailable"
  ) {
    return error(c, 503, code);
  }
  return error(c, 503, "credential_store_unavailable");
}

function parseStatus(raw: string | undefined): ModelEngineCredentialStatus | "all" | null {
  if (raw === undefined || raw === "") return "active";
  if (raw === "active" || raw === "revoked" || raw === "all") return raw;
  return null;
}

/** GET /api/model-engine/providers — allowlisted BYOK providers. */
modelEngineCredentials.get("/providers", (c) => {
  return c.json({ ok: true, providers: getModelEngineByokProviders() });
});

/** GET /api/model-engine/credentials?status=active|revoked|all */
modelEngineCredentials.get("/credentials", async (c) => {
  const status = parseStatus(c.req.query("status"));
  if (!status) return error(c, 400, "invalid_credential_status");
  const user = c.get("user");
  try {
    const credentials = await listCredentials(user.id, status === "all" ? undefined : status);
    return c.json({ ok: true, credentials });
  } catch (cause) {
    return storeError(c, cause);
  }
});

/** POST /api/model-engine/credentials — register an encrypted BYOK credential. */
modelEngineCredentials.post("/credentials", async (c) => {
  const idempotencyKey = validIdempotencyKey(c.req.header("idempotency-key"));
  if (!idempotencyKey) return error(c, 400, "invalid_idempotency_key");

  const parsed = await readJsonBodySafe(c);
  if (!parsed.ok) return jsonErrorResponse(c, parsed.error);
  const body = object(parsed.data);
  if (!body) return error(c, 400, "invalid_credential_payload");

  const providerId = typeof body.providerId === "string" ? body.providerId.trim() : "";
  if (!PROVIDER_ID_PATTERN.test(providerId)) return error(c, 400, "invalid_credential_provider_id");
  if (!isModelEngineByokProviderAllowed(providerId)) return error(c, 400, "provider_not_supported");

  const label = typeof body.label === "string" ? body.label.trim() : "";
  if (label.length < 1 || label.length > LABEL_MAX) return error(c, 400, "invalid_credential_label");

  const secret = typeof body.secret === "string" ? body.secret : "";
  if (secret.length < 1 || secret.length > SECRET_MAX) return error(c, 400, "invalid_credential_secret");

  const user = c.get("user");
  try {
    const result = await createCredential({
      userId: user.id,
      providerId,
      label,
      secret,
      idempotencyKey,
    });
    return c.json(
      { ok: true, credential: result.credential, idempotentReplay: result.idempotentReplay },
      result.idempotentReplay ? 200 : 201,
    );
  } catch (cause) {
    return storeError(c, cause);
  }
});

/**
 * POST /api/model-engine/credentials/:id/validate
 *
 * Ownership and active status are verified, but no verified provider adapter
 * exists yet, so validation is always unavailable and nothing is marked as
 * validated.
 */
modelEngineCredentials.post("/credentials/:id/validate", async (c) => {
  const credentialId = c.req.param("id");
  const user = c.get("user");
  try {
    const owned = await listCredentials(user.id, "active");
    const match = owned.find((credential) => credential.id === credentialId);
    if (!match) return error(c, 404, "credential_not_available");
    await getActiveCredentialForUse({
      userId: user.id,
      credentialId,
      providerId: match.providerId,
    });
    return error(c, 503, "credential_validation_unavailable");
  } catch (cause) {
    return storeError(c, cause);
  }
});

/** POST /api/model-engine/credentials/:id/rotate — replaces the secret. */
modelEngineCredentials.post("/credentials/:id/rotate", async (c) => {
  const credentialId = c.req.param("id");
  const idempotencyKey = validIdempotencyKey(c.req.header("idempotency-key"));
  if (!idempotencyKey) return error(c, 400, "invalid_idempotency_key");

  const parsed = await readJsonBodySafe(c);
  if (!parsed.ok) return jsonErrorResponse(c, parsed.error);
  const body = object(parsed.data);
  if (!body) return error(c, 400, "invalid_credential_payload");

  const secret = typeof body.secret === "string" ? body.secret : "";
  if (secret.length < 1 || secret.length > SECRET_MAX) return error(c, 400, "invalid_credential_secret");

  let label: string | undefined;
  if (body.label !== undefined && body.label !== null) {
    if (typeof body.label !== "string") return error(c, 400, "invalid_credential_label");
    label = body.label.trim();
    if (label.length < 1 || label.length > LABEL_MAX) return error(c, 400, "invalid_credential_label");
  }

  const user = c.get("user");
  try {
    const result = await rotateCredential({
      userId: user.id,
      credentialId,
      secret,
      ...(label === undefined ? {} : { label }),
      idempotencyKey,
    });
    return c.json({
      ok: true,
      credential: result.credential,
      rotatedFrom: result.rotatedFrom,
      idempotentReplay: result.idempotentReplay,
    }, 200);
  } catch (cause) {
    return storeError(c, cause);
  }
});

/** POST /api/model-engine/credentials/:id/revoke — idempotent revocation. */
modelEngineCredentials.post("/credentials/:id/revoke", async (c) => {
  const credentialId = c.req.param("id");
  const user = c.get("user");
  try {
    const result = await revokeCredential({ userId: user.id, credentialId });
    return c.json({ ok: true, credential: result.credential, revokedNow: result.revokedNow }, 200);
  } catch (cause) {
    return storeError(c, cause);
  }
});
