import { randomUUID } from "node:crypto";

/**
 * Model Engine credential audit trail.
 *
 * Audit rows use target_type `model_engine_credential`. Inference events are
 * written by a different helper that hard-codes target_type `gpu_job`, so this
 * module writes `audit_log` directly and never reuses that path.
 *
 * Metadata is allow-listed and sanitized. Provider secrets, ciphertext, nonce,
 * auth tags and request payloads are never written here.
 */
export const MODEL_ENGINE_CREDENTIAL_AUDIT_TARGET = "model_engine_credential";

export type ModelEngineCredentialAuditAction =
  | "model_engine.credential.created"
  | "model_engine.credential.validated"
  | "model_engine.credential.validation_failed"
  | "model_engine.credential.rotated"
  | "model_engine.credential.revoked";

export interface ModelEngineCredentialAuditInput {
  action: ModelEngineCredentialAuditAction;
  actorUserId: string;
  credentialId: string;
  providerId: string;
  label?: string | null;
  keyVersion?: string | null;
  /** Full secret fingerprint digest. Only its prefix is persisted. */
  fingerprint?: string | null;
  outcome?: "succeeded" | "failed" | null;
  errorCode?: string | null;
}

const PROVIDER_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const FINGERPRINT_PREFIX_LENGTH = 8;

const MODEL_ENGINE_CREDENTIAL_AUDIT_ACTIONS: ReadonlySet<string> = new Set<ModelEngineCredentialAuditAction>([
  "model_engine.credential.created",
  "model_engine.credential.validated",
  "model_engine.credential.validation_failed",
  "model_engine.credential.rotated",
  "model_engine.credential.revoked",
]);

/**
 * Runtime allowlist check for audit actions. TypeScript narrows callers at
 * compile time, but the store must also reject an unexpected string at runtime
 * before touching `audit_log`.
 */
export function assertModelEngineCredentialAuditAction(
  action: unknown,
): ModelEngineCredentialAuditAction {
  if (typeof action !== "string" || !MODEL_ENGINE_CREDENTIAL_AUDIT_ACTIONS.has(action)) {
    throw new Error("invalid_credential_audit_action");
  }
  return action as ModelEngineCredentialAuditAction;
}

function cleanString(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, max);
}

/**
 * Build the allow-listed audit metadata object. `providerId` is rejected when
 * it does not match the documented provider identifier format; every other
 * value is truncated to a safe maximum.
 */
export function buildModelEngineCredentialAuditMeta(
  input: ModelEngineCredentialAuditInput,
): Record<string, string> {
  const providerId = cleanString(input.providerId, 64);
  if (!providerId || !PROVIDER_PATTERN.test(providerId)) {
    throw new Error("invalid_credential_provider_id");
  }
  const meta: Record<string, string> = { providerId };
  const label = cleanString(input.label, 80);
  if (label) meta.label = label;
  const keyVersion = cleanString(input.keyVersion, 32);
  if (keyVersion) meta.keyVersion = keyVersion;
  const fingerprint = cleanString(input.fingerprint, 256);
  if (fingerprint) meta.fingerprintPrefix = fingerprint.slice(0, FINGERPRINT_PREFIX_LENGTH);
  if (input.outcome === "succeeded" || input.outcome === "failed") meta.outcome = input.outcome;
  const errorCode = cleanString(input.errorCode, 80);
  if (errorCode) meta.errorCode = errorCode;
  return meta;
}

function assertTarget(input: ModelEngineCredentialAuditInput): { providerId: string; credentialId: string; actorUserId: string } {
  const credentialId = cleanString(input.credentialId, 200);
  const actorUserId = cleanString(input.actorUserId, 200);
  if (!credentialId) throw new Error("invalid_credential_target");
  if (!actorUserId) throw new Error("invalid_credential_actor");
  return { providerId: cleanString(input.providerId, 64) ?? "", credentialId, actorUserId };
}

/** Append one audit row inside the caller's PostgreSQL transaction. */
export async function appendModelEngineCredentialAuditPg(
  client: import("pg").PoolClient,
  input: ModelEngineCredentialAuditInput,
  now: number = Date.now(),
): Promise<void> {
  const action = assertModelEngineCredentialAuditAction(input.action);
  const target = assertTarget(input);
  const meta = buildModelEngineCredentialAuditMeta(input);
  await client.query(
    `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
     VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)`,
    [
      randomUUID(),
      target.actorUserId,
      action,
      MODEL_ENGINE_CREDENTIAL_AUDIT_TARGET,
      target.credentialId,
      JSON.stringify(meta),
      new Date(now),
    ],
  );
}

/** Append one audit row inside the caller's SQLite transaction. */
export function appendModelEngineCredentialAuditSqlite(
  db: { prepare: (sql: string) => { run: (...params: any[]) => unknown } },
  input: ModelEngineCredentialAuditInput,
  now: number = Date.now(),
): void {
  const action = assertModelEngineCredentialAuditAction(input.action);
  const target = assertTarget(input);
  const meta = buildModelEngineCredentialAuditMeta(input);
  db.prepare(
    `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
     VALUES(?,?,?,?,?,?,?)`,
  ).run(
    randomUUID(),
    target.actorUserId,
    action,
    MODEL_ENGINE_CREDENTIAL_AUDIT_TARGET,
    target.credentialId,
    JSON.stringify(meta),
    now,
  );
}
