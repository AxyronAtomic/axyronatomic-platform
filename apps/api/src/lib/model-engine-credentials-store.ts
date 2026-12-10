import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { isPg, pg, tx } from "./db.ts";
import { state } from "./state.ts";
import {
  decryptProviderCredentialSecret,
  encryptProviderCredentialSecret,
  type ProviderCredentialCiphertext,
  type ProviderCredentialContext,
} from "./model-engine-credentials.ts";
import { getModelEngineCredentialsKey, getModelEngineCredentialsKeyForVersion } from "./model-engine-flags.ts";
import {
  appendModelEngineCredentialAuditPg,
  appendModelEngineCredentialAuditSqlite,
  type ModelEngineCredentialAuditAction,
} from "./model-engine-audit.ts";

/**
 * Safe, non-secret credential metadata. This is the only credential shape the
 * API layer may return: ciphertext, nonce, auth tag and plaintext secrets are
 * never part of it.
 */
export interface ModelEngineCredentialMetadata {
  id: string;
  providerId: string;
  label: string;
  status: ModelEngineCredentialStatus;
  keyVersion: string;
  fingerprint: string | null;
  accountLabel: string | null;
  lastValidatedAt: number | null;
  createdAt: number;
  updatedAt: number;
  revokedAt: number | null;
}

export type ModelEngineCredentialStatus = "active" | "revoked";

/** Encrypted material for server-side decryption. Never serialized to clients. */
export interface ModelEngineCredentialSecretMaterial {
  ciphertext: string;
  nonce: string;
  authTag: string;
  keyVersion: string;
}

export interface ModelEngineActiveCredential {
  credential: ModelEngineCredentialMetadata;
  ciphertext: ModelEngineCredentialSecretMaterial;
}

export interface CreateModelEngineCredentialInput {
  userId: string;
  providerId: string;
  label: string;
  secret: string;
  idempotencyKey: string;
  keyVersion?: string;
}

export interface CreateModelEngineCredentialResult {
  credential: ModelEngineCredentialMetadata;
  idempotentReplay: boolean;
}

export interface RotateModelEngineCredentialInput {
  userId: string;
  credentialId: string;
  secret: string;
  label?: string;
  idempotencyKey: string;
  keyVersion?: string;
}

export interface RotateModelEngineCredentialResult {
  credential: ModelEngineCredentialMetadata;
  rotatedFrom: string | null;
  idempotentReplay: boolean;
}

export interface RevokeModelEngineCredentialResult {
  credential: ModelEngineCredentialMetadata;
  revokedNow: boolean;
}

export interface RecordModelEngineCredentialValidationInput {
  userId: string;
  credentialId: string;
  valid: boolean;
  accountLabel?: string | null;
}

/**
 * Stable, non-leaky credential store error. Codes are intentionally generic so
 * callers can map them to 4xx responses without revealing whether a credential
 * exists for another user.
 */
export class ModelEngineCredentialStoreError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "ModelEngineCredentialStoreError";
  }
}

const USER_ID_PATTERN = /^[^\0]{1,200}$/;
const PROVIDER_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
const KEY_VERSION_PATTERN = /^[A-Za-z0-9._-]{1,32}$/;
const ACCOUNT_LABEL_PATTERN = /^[A-Za-z0-9._@-]{1,80}$/;
const LABEL_MAX = 80;
const FINGERPRINT_PREFIX_LENGTH = 8;

function fail(code: string): never {
  throw new ModelEngineCredentialStoreError(code);
}

function requireUserId(value: unknown): string {
  const userId = typeof value === "string" ? value : "";
  if (!USER_ID_PATTERN.test(userId)) fail("invalid_credential_user");
  return userId;
}

function requireProviderId(value: unknown): string {
  const providerId = typeof value === "string" ? value : "";
  if (!PROVIDER_ID_PATTERN.test(providerId)) fail("invalid_credential_provider_id");
  return providerId;
}

function requireCredentialId(value: unknown): string {
  const credentialId = typeof value === "string" ? value : "";
  if (!credentialId || credentialId.length > 200 || credentialId.includes("\0")) fail("invalid_credential_id");
  return credentialId;
}

function requireLabel(value: unknown): string {
  const label = typeof value === "string" ? value.trim() : "";
  if (label.length < 1 || label.length > LABEL_MAX) fail("invalid_credential_label");
  return label;
}

function requireSecret(value: unknown): string {
  if (typeof value !== "string" || value.length < 1 || value.length > 8192) fail("invalid_credential_secret");
  return value;
}

function requireIdempotencyKey(value: unknown): string {
  const key = typeof value === "string" ? value : "";
  if (!IDEMPOTENCY_KEY_PATTERN.test(key)) fail("invalid_credential_idempotency_key");
  return key;
}

function requireKeyVersion(value: unknown): string {
  const version = typeof value === "string" ? value.trim() : "";
  if (!KEY_VERSION_PATTERN.test(version)) fail("invalid_credential_key_version");
  return version;
}

function optionalAccountLabel(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const label = typeof value === "string" ? value.trim() : "";
  if (!ACCOUNT_LABEL_PATTERN.test(label)) fail("invalid_credential_account_label");
  return label;
}

function toMs(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function mapMetadata(row: any): ModelEngineCredentialMetadata {
  const status = row?.status;
  if (status !== "active" && status !== "revoked") fail("invalid_credential_status");
  return {
    id: String(row.id),
    providerId: String(row.provider_id),
    label: String(row.label),
    status,
    keyVersion: String(row.key_version),
    // Only a short prefix is exposed; the full digest never leaves the store.
    fingerprint: row.secret_fingerprint
      ? String(row.secret_fingerprint).slice(0, FINGERPRINT_PREFIX_LENGTH)
      : null,
    accountLabel: row.account_label ? String(row.account_label) : null,
    lastValidatedAt: toMs(row.last_validated_at),
    createdAt: toMs(row.created_at) ?? 0,
    updatedAt: toMs(row.updated_at) ?? 0,
    revokedAt: toMs(row.revoked_at),
  };
}

/** Deterministic fingerprint of the credential identity (never the secret). */
function credentialFingerprint(providerId: string, label: string): string {
  return createHash("sha256")
    .update(JSON.stringify({ providerId, label }), "utf8")
    .digest("hex");
}

/**
 * SHA-256 of the stable request identity, used for idempotent replays. The
 * secret fingerprint and key version are included so that reusing an
 * idempotency key with a different secret or key version is rejected instead
 * of replaying the previous credential.
 */
function requestHash(
  providerId: string,
  label: string,
  secretFingerprintValue: string,
  keyVersion: string,
): string {
  return createHash("sha256")
    .update(JSON.stringify({ providerId, label, secretFingerprint: secretFingerprintValue, keyVersion }), "utf8")
    .digest("hex");
}

/** HMAC-SHA256(masterKey, `${fingerprint}\0${secret}`), truncated for storage. */
function secretFingerprint(masterKeyBase64: string, fingerprint: string, secret: string): string {
  return createHmac("sha256", Buffer.from(masterKeyBase64, "base64"))
    .update(`${fingerprint}\0${secret}`, "utf8")
    .digest("hex")
    .slice(0, 32);
}

interface RequestIdentity {
  masterKeyBase64: string;
  fingerprint: string;
  secretFingerprint: string;
  keyVersion: string;
  requestHash: string;
}

/** Compute the full request identity without encrypting the secret. */
function computeRequestIdentity(input: {
  providerId: string;
  label: string;
  secret: string;
  keyVersion?: string;
}): RequestIdentity {
  const { masterKeyBase64, keyVersion: configuredVersion } = getModelEngineCredentialsKey();
  const keyVersion = input.keyVersion === undefined ? configuredVersion : requireKeyVersion(input.keyVersion);
  const fingerprint = credentialFingerprint(input.providerId, input.label);
  const secretFingerprintValue = secretFingerprint(masterKeyBase64, fingerprint, input.secret);
  return {
    masterKeyBase64,
    fingerprint,
    secretFingerprint: secretFingerprintValue,
    keyVersion,
    requestHash: requestHash(input.providerId, input.label, secretFingerprintValue, keyVersion),
  };
}

interface PreparedCredential {
  credentialId: string;
  now: number;
  providerId: string;
  label: string;
  idempotencyKey: string;
  requestHash: string;
  fingerprint: string;
  secretFingerprint: string;
  keyVersion: string;
  encrypted: ProviderCredentialCiphertext;
}

function prepareCredential(input: {
  userId: string;
  credentialId: string;
  providerId: string;
  label: string;
  secret: string;
  idempotencyKey: string;
  keyVersion?: string;
}): PreparedCredential {
  const identity = computeRequestIdentity({
    providerId: input.providerId,
    label: input.label,
    secret: input.secret,
    keyVersion: input.keyVersion,
  });
  const context: ProviderCredentialContext = {
    userId: input.userId,
    credentialId: input.credentialId,
    providerId: input.providerId,
  };
  const encrypted = encryptProviderCredentialSecret(
    input.secret,
    context,
    identity.masterKeyBase64,
    identity.keyVersion,
  );
  return {
    credentialId: input.credentialId,
    now: Date.now(),
    providerId: input.providerId,
    label: input.label,
    idempotencyKey: input.idempotencyKey,
    requestHash: identity.requestHash,
    fingerprint: identity.fingerprint,
    secretFingerprint: identity.secretFingerprint,
    keyVersion: identity.keyVersion,
    encrypted,
  };
}

function replayOrConflict(row: any, expectedHash: string): CreateModelEngineCredentialResult {
  if (row.status === "revoked") fail("credential_revoked_replay");
  if (String(row.request_hash ?? "") !== expectedHash) {
    fail("idempotency_key_reused_with_different_request");
  }
  return { credential: mapMetadata(row), idempotentReplay: true };
}

/** SQLite driver constraint codes; never surface the raw driver message. */
function isSqliteConstraint(error: unknown): boolean {
  const code = String((error as { code?: unknown })?.code ?? "");
  return code === "SQLITE_CONSTRAINT" || code.startsWith("SQLITE_CONSTRAINT_");
}

function randomBase64(bytes: number): string {
  return randomBytes(bytes).toString("base64");
}

/** Overwrite encrypted columns with random bytes so the secret is unrecoverable. */
function shredValue(original: unknown, expectedBytes?: number): string {
  const bytes = expectedBytes ?? Math.max(1, Buffer.from(String(original ?? ""), "base64").length);
  return randomBase64(bytes);
}

function auditBase(
  action: ModelEngineCredentialAuditAction,
  input: { userId: string; credentialId: string; providerId: string; label: string; keyVersion: string; fingerprint: string; outcome?: "succeeded" | "failed" },
) {
  return {
    action,
    actorUserId: input.userId,
    credentialId: input.credentialId,
    providerId: input.providerId,
    label: input.label,
    keyVersion: input.keyVersion,
    fingerprint: input.fingerprint,
    outcome: input.outcome ?? "succeeded",
  } as const;
}

/**
 * Register an encrypted provider credential for a user.
 *
 * - Same `(user, idempotencyKey)` with the same request identity replays the
 *   existing row; a different request identity is rejected.
 * - Only one `active` credential per `(user, provider)` is allowed.
 * - The credential and its audit row are written in the same transaction, so a
 *   failed audit rolls the insert back (fail-closed).
 */
export async function createCredential(
  input: CreateModelEngineCredentialInput,
): Promise<CreateModelEngineCredentialResult> {
  const userId = requireUserId(input?.userId);
  const providerId = requireProviderId(input?.providerId);
  const label = requireLabel(input?.label);
  const secret = requireSecret(input?.secret);
  const idempotencyKey = requireIdempotencyKey(input?.idempotencyKey);
  const credentialId = randomUUID();
  const expectedRequestHash = computeRequestIdentity({
    providerId,
    label,
    secret,
    keyVersion: input.keyVersion,
  }).requestHash;

  if (isPg()) {
    return tx(async (client) => {
      const existing = await client.query(
        "SELECT * FROM model_engine_credentials WHERE user_id=$1 AND idempotency_key=$2",
        [userId, idempotencyKey],
      );
      if (existing.rows[0]) {
        return replayOrConflict(existing.rows[0], expectedRequestHash);
      }
      const active = await client.query(
        "SELECT id FROM model_engine_credentials WHERE user_id=$1 AND provider_id=$2 AND status='active'",
        [userId, providerId],
      );
      if (active.rows[0]) fail("credential_already_exists_for_provider");

      const prepared = prepareCredential({ userId, credentialId, providerId, label, secret, idempotencyKey, keyVersion: input.keyVersion });
      const inserted = await client.query(
        `INSERT INTO model_engine_credentials
         (id,user_id,provider_id,label,ciphertext,nonce,auth_tag,key_version,status,last_validated_at,created_at,updated_at,revoked_at,idempotency_key,request_hash,secret_fingerprint,account_label)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,'active',NULL,$9,$9,NULL,$10,$11,$12,NULL)
         ON CONFLICT DO NOTHING RETURNING *`,
        [
          prepared.credentialId, userId, providerId, label,
          prepared.encrypted.ciphertext, prepared.encrypted.nonce, prepared.encrypted.authTag, prepared.keyVersion,
          prepared.now, idempotencyKey, prepared.requestHash, prepared.secretFingerprint,
        ],
      );
      if (!inserted.rows[0]) {
        const concurrent = await client.query(
          "SELECT * FROM model_engine_credentials WHERE user_id=$1 AND idempotency_key=$2",
          [userId, idempotencyKey],
        );
        if (concurrent.rows[0]) return replayOrConflict(concurrent.rows[0], prepared.requestHash);
        fail("credential_already_exists_for_provider");
      }
      await appendModelEngineCredentialAuditPg(
        client,
        auditBase("model_engine.credential.created", {
          userId, credentialId: prepared.credentialId, providerId, label,
          keyVersion: prepared.keyVersion, fingerprint: prepared.secretFingerprint,
        }),
        prepared.now,
      );
      return { credential: mapMetadata(inserted.rows[0]), idempotentReplay: false };
    });
  }

  const db = state.sqlite;
  if (!db) fail("credential_database_unavailable");
  return db.transaction(() => {
    const existing = db.prepare(
      "SELECT * FROM model_engine_credentials WHERE user_id=? AND idempotency_key=?",
    ).get(userId, idempotencyKey) as any;
    if (existing) {
      return replayOrConflict(existing, expectedRequestHash);
    }
    const active = db.prepare(
      "SELECT id FROM model_engine_credentials WHERE user_id=? AND provider_id=? AND status='active'",
    ).get(userId, providerId);
    if (active) fail("credential_already_exists_for_provider");

    const prepared = prepareCredential({ userId, credentialId, providerId, label, secret, idempotencyKey, keyVersion: input.keyVersion });
    try {
      db.prepare(
        `INSERT INTO model_engine_credentials
         (id,user_id,provider_id,label,ciphertext,nonce,auth_tag,key_version,status,last_validated_at,created_at,updated_at,revoked_at,idempotency_key,request_hash,secret_fingerprint,account_label)
         VALUES(?,?,?,?,?,?,?,?, 'active',NULL,?,?,NULL,?,?,?,NULL)`,
      ).run(
        prepared.credentialId, userId, providerId, label,
        prepared.encrypted.ciphertext, prepared.encrypted.nonce, prepared.encrypted.authTag, prepared.keyVersion,
        prepared.now, prepared.now, idempotencyKey, prepared.requestHash, prepared.secretFingerprint,
      );
    } catch (error) {
      if (!isSqliteConstraint(error)) throw error;
      // Never leak the driver message: resolve the same way the pre-checks do.
      const raced = db.prepare(
        "SELECT * FROM model_engine_credentials WHERE user_id=? AND idempotency_key=?",
      ).get(userId, idempotencyKey) as any;
      if (raced) return replayOrConflict(raced, prepared.requestHash);
      fail("credential_already_exists_for_provider");
    }
    appendModelEngineCredentialAuditSqlite(
      db,
      auditBase("model_engine.credential.created", {
        userId, credentialId: prepared.credentialId, providerId, label,
        keyVersion: prepared.keyVersion, fingerprint: prepared.secretFingerprint,
      }),
      prepared.now,
    );
    const row = db.prepare("SELECT * FROM model_engine_credentials WHERE id=?").get(prepared.credentialId) as any;
    return { credential: mapMetadata(row), idempotentReplay: false };
  }).immediate();
}

/** List only safe metadata for the authenticated owner. Never returns secrets. */
export async function listCredentials(
  userIdInput: string,
  status?: ModelEngineCredentialStatus,
): Promise<ModelEngineCredentialMetadata[]> {
  const userId = requireUserId(userIdInput);
  if (status !== undefined && status !== "active" && status !== "revoked") {
    fail("invalid_credential_status");
  }
  if (isPg()) {
    const result = status
      ? await pg().query(
        "SELECT * FROM model_engine_credentials WHERE user_id=$1 AND status=$2 ORDER BY created_at DESC, id DESC",
        [userId, status],
      )
      : await pg().query(
        "SELECT * FROM model_engine_credentials WHERE user_id=$1 ORDER BY created_at DESC, id DESC",
        [userId],
      );
    return result.rows.map(mapMetadata);
  }
  const db = state.sqlite;
  if (!db) fail("credential_database_unavailable");
  const rows = status
    ? db.prepare(
      "SELECT * FROM model_engine_credentials WHERE user_id=? AND status=? ORDER BY created_at DESC, id DESC",
    ).all(userId, status)
    : db.prepare(
      "SELECT * FROM model_engine_credentials WHERE user_id=? ORDER BY created_at DESC, id DESC",
    ).all(userId);
  return (rows as any[]).map(mapMetadata);
}

/**
 * Resolve encrypted material for server-side provider calls.
 *
 * Returns data only when the credential belongs to the user, matches the
 * expected provider and is `active`. Otherwise a single generic
 * `credential_not_available` error is raised.
 */
export async function getActiveCredentialForUse(input: {
  userId: string;
  credentialId: string;
  providerId: string;
}): Promise<ModelEngineActiveCredential> {
  const userId = requireUserId(input?.userId);
  const credentialId = requireCredentialId(input?.credentialId);
  const providerId = requireProviderId(input?.providerId);

  let row: any;
  if (isPg()) {
    const result = await pg().query(
      `SELECT * FROM model_engine_credentials
       WHERE id=$1 AND user_id=$2 AND provider_id=$3 AND status='active'`,
      [credentialId, userId, providerId],
    );
    row = result.rows[0];
  } else {
    const db = state.sqlite;
    if (!db) fail("credential_database_unavailable");
    row = db.prepare(
      `SELECT * FROM model_engine_credentials
       WHERE id=? AND user_id=? AND provider_id=? AND status='active'`,
    ).get(credentialId, userId, providerId);
  }
  if (!row) fail("credential_not_available");
  return {
    credential: mapMetadata(row),
    ciphertext: {
      ciphertext: String(row.ciphertext),
      nonce: String(row.nonce),
      authTag: String(row.auth_tag),
      keyVersion: String(row.key_version),
    },
  };
}

/**
 * Revoke a credential and crypto-shred its encrypted columns. Idempotent: an
 * already-revoked credential is returned unchanged without a second audit row.
 */
export async function revokeCredential(input: {
  userId: string;
  credentialId: string;
}): Promise<RevokeModelEngineCredentialResult> {
  const userId = requireUserId(input?.userId);
  const credentialId = requireCredentialId(input?.credentialId);

  if (isPg()) {
    return tx(async (client) => {
      const selected = await client.query(
        "SELECT * FROM model_engine_credentials WHERE id=$1 AND user_id=$2 FOR UPDATE",
        [credentialId, userId],
      );
      const row = selected.rows[0];
      if (!row) fail("credential_not_available");
      if (row.status === "revoked") return { credential: mapMetadata(row), revokedNow: false };

      const now = Date.now();
      const updated = await client.query(
        `UPDATE model_engine_credentials
         SET ciphertext=$1,nonce=$2,auth_tag=$3,status='revoked',revoked_at=$4,updated_at=$4,
             secret_fingerprint=NULL,request_hash=NULL
         WHERE id=$5 AND user_id=$6 RETURNING *`,
        [shredValue(row.ciphertext), shredValue(row.nonce, 12), shredValue(row.auth_tag, 16), now, credentialId, userId],
      );
      await appendModelEngineCredentialAuditPg(
        client,
        auditBase("model_engine.credential.revoked", {
          userId, credentialId, providerId: String(row.provider_id), label: String(row.label),
          keyVersion: String(row.key_version), fingerprint: String(row.secret_fingerprint ?? ""),
        }),
        now,
      );
      return { credential: mapMetadata(updated.rows[0]), revokedNow: true };
    });
  }

  const db = state.sqlite;
  if (!db) fail("credential_database_unavailable");
  return db.transaction(() => {
    const row = db.prepare(
      "SELECT * FROM model_engine_credentials WHERE id=? AND user_id=?",
    ).get(credentialId, userId) as any;
    if (!row) fail("credential_not_available");
    if (row.status === "revoked") return { credential: mapMetadata(row), revokedNow: false };
    const now = Date.now();
    db.prepare(
      `UPDATE model_engine_credentials
       SET ciphertext=?,nonce=?,auth_tag=?,status='revoked',revoked_at=?,updated_at=?,
           secret_fingerprint=NULL,request_hash=NULL
       WHERE id=? AND user_id=?`,
    ).run(shredValue(row.ciphertext), shredValue(row.nonce, 12), shredValue(row.auth_tag, 16), now, now, credentialId, userId);
    appendModelEngineCredentialAuditSqlite(
      db,
      auditBase("model_engine.credential.revoked", {
        userId, credentialId, providerId: String(row.provider_id), label: String(row.label),
        keyVersion: String(row.key_version), fingerprint: String(row.secret_fingerprint ?? ""),
      }),
      now,
    );
    const updated = db.prepare("SELECT * FROM model_engine_credentials WHERE id=?").get(credentialId) as any;
    return { credential: mapMetadata(updated), revokedNow: true };
  }).immediate();
}

/**
 * Rotate a credential: insert a new active row and revoke the previous one in
 * the same transaction, preserving at most one active credential per provider.
 */
export async function rotateCredential(
  input: RotateModelEngineCredentialInput,
): Promise<RotateModelEngineCredentialResult> {
  const userId = requireUserId(input?.userId);
  const credentialId = requireCredentialId(input?.credentialId);
  const secret = requireSecret(input?.secret);
  const idempotencyKey = requireIdempotencyKey(input?.idempotencyKey);
  const newCredentialId = randomUUID();

  if (isPg()) {
    return tx(async (client) => {
      const existing = await client.query(
        "SELECT * FROM model_engine_credentials WHERE user_id=$1 AND idempotency_key=$2",
        [userId, idempotencyKey],
      );
      if (existing.rows[0]) {
        const replay = existing.rows[0];
        if (replay.status === "revoked") fail("credential_revoked_replay");
        const expectedProvider = requireProviderId(replay.provider_id);
        const expectedLabel = input.label === undefined ? requireLabel(replay.label) : requireLabel(input.label);
        const expectedHash = computeRequestIdentity({
          providerId: expectedProvider,
          label: expectedLabel,
          secret,
          keyVersion: input.keyVersion,
        }).requestHash;
        if (String(replay.request_hash ?? "") !== expectedHash) fail("idempotency_key_reused_with_different_request");
        const previous = await client.query(
          "SELECT id FROM model_engine_credentials WHERE user_id=$1 AND provider_id=$2 AND status='revoked' AND revoked_at=$3 ORDER BY id LIMIT 1",
          [userId, expectedProvider, toMs(replay.created_at)],
        );
        return {
          credential: mapMetadata(replay),
          rotatedFrom: previous.rows[0] ? String(previous.rows[0].id) : null,
          idempotentReplay: true,
        };
      }

      const selected = await client.query(
        "SELECT * FROM model_engine_credentials WHERE id=$1 AND user_id=$2 FOR UPDATE",
        [credentialId, userId],
      );
      const old = selected.rows[0];
      if (!old || old.status !== "active") fail("credential_not_available");

      const providerId = requireProviderId(old.provider_id);
      const label = input.label === undefined ? requireLabel(old.label) : requireLabel(input.label);
      const prepared = prepareCredential({ userId, credentialId: newCredentialId, providerId, label, secret, idempotencyKey, keyVersion: input.keyVersion });
      const now = prepared.now;

      await client.query(
        `UPDATE model_engine_credentials
         SET ciphertext=$1,nonce=$2,auth_tag=$3,status='revoked',revoked_at=$4,updated_at=$4,
             secret_fingerprint=NULL,request_hash=NULL
         WHERE id=$5 AND user_id=$6`,
        [shredValue(old.ciphertext), shredValue(old.nonce, 12), shredValue(old.auth_tag, 16), now, credentialId, userId],
      );
      const inserted = await client.query(
        `INSERT INTO model_engine_credentials
         (id,user_id,provider_id,label,ciphertext,nonce,auth_tag,key_version,status,last_validated_at,created_at,updated_at,revoked_at,idempotency_key,request_hash,secret_fingerprint,account_label)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,'active',NULL,$9,$9,NULL,$10,$11,$12,NULL)
         RETURNING *`,
        [
          prepared.credentialId, userId, providerId, label,
          prepared.encrypted.ciphertext, prepared.encrypted.nonce, prepared.encrypted.authTag, prepared.keyVersion,
          now, idempotencyKey, prepared.requestHash, prepared.secretFingerprint,
        ],
      );
      await appendModelEngineCredentialAuditPg(
        client,
        auditBase("model_engine.credential.revoked", {
          userId, credentialId, providerId: String(old.provider_id), label: String(old.label),
          keyVersion: String(old.key_version), fingerprint: String(old.secret_fingerprint ?? ""),
        }),
        now,
      );
      await appendModelEngineCredentialAuditPg(
        client,
        auditBase("model_engine.credential.rotated", {
          userId, credentialId: prepared.credentialId, providerId, label,
          keyVersion: prepared.keyVersion, fingerprint: prepared.secretFingerprint,
        }),
        now,
      );
      return { credential: mapMetadata(inserted.rows[0]), rotatedFrom: credentialId, idempotentReplay: false };
    });
  }

  const db = state.sqlite;
  if (!db) fail("credential_database_unavailable");
  return db.transaction(() => {
    const existing = db.prepare(
      "SELECT * FROM model_engine_credentials WHERE user_id=? AND idempotency_key=?",
    ).get(userId, idempotencyKey) as any;
    if (existing) {
      if (existing.status === "revoked") fail("credential_revoked_replay");
      const expectedProvider = requireProviderId(existing.provider_id);
      const expectedLabel = input.label === undefined ? requireLabel(existing.label) : requireLabel(input.label);
      const expectedHash = computeRequestIdentity({
        providerId: expectedProvider,
        label: expectedLabel,
        secret,
        keyVersion: input.keyVersion,
      }).requestHash;
      if (String(existing.request_hash ?? "") !== expectedHash) fail("idempotency_key_reused_with_different_request");
      const previous = db.prepare(
        "SELECT id FROM model_engine_credentials WHERE user_id=? AND provider_id=? AND status='revoked' AND revoked_at=? ORDER BY id LIMIT 1",
      ).get(userId, expectedProvider, toMs(existing.created_at)) as { id: string } | undefined;
      return {
        credential: mapMetadata(existing),
        rotatedFrom: previous ? previous.id : null,
        idempotentReplay: true,
      };
    }

    const old = db.prepare(
      "SELECT * FROM model_engine_credentials WHERE id=? AND user_id=?",
    ).get(credentialId, userId) as any;
    if (!old || old.status !== "active") fail("credential_not_available");

    const providerId = requireProviderId(old.provider_id);
    const label = input.label === undefined ? requireLabel(old.label) : requireLabel(input.label);
    const prepared = prepareCredential({ userId, credentialId: newCredentialId, providerId, label, secret, idempotencyKey, keyVersion: input.keyVersion });
    const now = prepared.now;

    db.prepare(
      `UPDATE model_engine_credentials
       SET ciphertext=?,nonce=?,auth_tag=?,status='revoked',revoked_at=?,updated_at=?,
           secret_fingerprint=NULL,request_hash=NULL
       WHERE id=? AND user_id=?`,
    ).run(shredValue(old.ciphertext), shredValue(old.nonce, 12), shredValue(old.auth_tag, 16), now, now, credentialId, userId);
    try {
      db.prepare(
        `INSERT INTO model_engine_credentials
         (id,user_id,provider_id,label,ciphertext,nonce,auth_tag,key_version,status,last_validated_at,created_at,updated_at,revoked_at,idempotency_key,request_hash,secret_fingerprint,account_label)
         VALUES(?,?,?,?,?,?,?,?, 'active',NULL,?,?,NULL,?,?,?,NULL)`,
      ).run(
        prepared.credentialId, userId, providerId, label,
        prepared.encrypted.ciphertext, prepared.encrypted.nonce, prepared.encrypted.authTag, prepared.keyVersion,
        now, now, idempotencyKey, prepared.requestHash, prepared.secretFingerprint,
      );
    } catch (error) {
      if (!isSqliteConstraint(error)) throw error;
      // Resolve a concurrent unique conflict without leaking the driver message.
      const raced = db.prepare(
        "SELECT * FROM model_engine_credentials WHERE user_id=? AND idempotency_key=?",
      ).get(userId, idempotencyKey) as any;
      if (raced) {
        if (raced.status === "revoked") fail("credential_revoked_replay");
        const racedProvider = requireProviderId(raced.provider_id);
        const racedLabel = input.label === undefined ? requireLabel(raced.label) : requireLabel(input.label);
        const racedHash = computeRequestIdentity({
          providerId: racedProvider,
          label: racedLabel,
          secret,
          keyVersion: input.keyVersion,
        }).requestHash;
        if (String(raced.request_hash ?? "") !== racedHash) fail("idempotency_key_reused_with_different_request");
        return {
          credential: mapMetadata(raced),
          rotatedFrom: credentialId,
          idempotentReplay: true,
        };
      }
      fail("credential_already_exists_for_provider");
    }
    appendModelEngineCredentialAuditSqlite(
      db,
      auditBase("model_engine.credential.revoked", {
        userId, credentialId, providerId: String(old.provider_id), label: String(old.label),
        keyVersion: String(old.key_version), fingerprint: String(old.secret_fingerprint ?? ""),
      }),
      now,
    );
    appendModelEngineCredentialAuditSqlite(
      db,
      auditBase("model_engine.credential.rotated", {
        userId, credentialId: prepared.credentialId, providerId, label,
        keyVersion: prepared.keyVersion, fingerprint: prepared.secretFingerprint,
      }),
      now,
    );
    const inserted = db.prepare("SELECT * FROM model_engine_credentials WHERE id=?").get(prepared.credentialId) as any;
    return { credential: mapMetadata(inserted), rotatedFrom: credentialId, idempotentReplay: false };
  }).immediate();
}

/**
 * Record the outcome of a provider-side credential validation. Only
 * `last_validated_at` and an optional account label are updated; the secret is
 * never part of the write or the audit metadata.
 */
export async function recordCredentialValidation(
  input: RecordModelEngineCredentialValidationInput,
): Promise<ModelEngineCredentialMetadata> {
  const userId = requireUserId(input?.userId);
  const credentialId = requireCredentialId(input?.credentialId);
  if (typeof input?.valid !== "boolean") fail("invalid_credential_validation");
  const valid = input.valid;
  const accountLabel = optionalAccountLabel(input.accountLabel);
  const action: ModelEngineCredentialAuditAction = valid
    ? "model_engine.credential.validated"
    : "model_engine.credential.validation_failed";

  if (isPg()) {
    return tx(async (client) => {
      const selected = await client.query(
        "SELECT * FROM model_engine_credentials WHERE id=$1 AND user_id=$2 FOR UPDATE",
        [credentialId, userId],
      );
      const row = selected.rows[0];
      if (!row || row.status !== "active") fail("credential_not_available");
      const now = Date.now();
      const updated = await client.query(
        `UPDATE model_engine_credentials
         SET last_validated_at=$1,updated_at=$1,account_label=COALESCE($2,account_label)
         WHERE id=$3 AND user_id=$4 RETURNING *`,
        [now, accountLabel, credentialId, userId],
      );
      await appendModelEngineCredentialAuditPg(
        client,
        auditBase(action, {
          userId, credentialId, providerId: String(row.provider_id), label: String(row.label),
          keyVersion: String(row.key_version), fingerprint: String(row.secret_fingerprint ?? ""),
          outcome: valid ? "succeeded" : "failed",
        }),
        now,
      );
      return mapMetadata(updated.rows[0]);
    });
  }

  const db = state.sqlite;
  if (!db) fail("credential_database_unavailable");
  return db.transaction(() => {
    const row = db.prepare(
      "SELECT * FROM model_engine_credentials WHERE id=? AND user_id=?",
    ).get(credentialId, userId) as any;
    if (!row || row.status !== "active") fail("credential_not_available");
    const now = Date.now();
    db.prepare(
      `UPDATE model_engine_credentials
       SET last_validated_at=?,updated_at=?,account_label=COALESCE(?,account_label)
       WHERE id=? AND user_id=?`,
    ).run(now, now, accountLabel, credentialId, userId);
    appendModelEngineCredentialAuditSqlite(
      db,
      auditBase(action, {
        userId, credentialId, providerId: String(row.provider_id), label: String(row.label),
        keyVersion: String(row.key_version), fingerprint: String(row.secret_fingerprint ?? ""),
        outcome: valid ? "succeeded" : "failed",
      }),
      now,
    );
    const updated = db.prepare("SELECT * FROM model_engine_credentials WHERE id=?").get(credentialId) as any;
    return mapMetadata(updated);
  }).immediate();
}

/**
 * Decrypt a credential resolved by `getActiveCredentialForUse`. Kept here so
 * callers never need to import the raw cipher context.
 *
 * The key is resolved by the row's own `key_version`, not by the currently
 * active version: after a master-key rotation old rows stay usable while the
 * historical key is present in `MODEL_ENGINE_CREDENTIALS_KEYS`. If that version
 * is not available the call fails closed with
 * `model_engine_credentials_key_version_unavailable` and no secret is returned.
 * Re-encrypting existing rows onto the new key is a separate, pending job.
 */
export function decryptActiveCredentialSecret(
  credential: ModelEngineActiveCredential,
  userId: string,
): string {
  const { masterKeyBase64 } = getModelEngineCredentialsKeyForVersion(credential.ciphertext.keyVersion);
  return decryptProviderCredentialSecret(
    credential.ciphertext,
    { userId: requireUserId(userId), credentialId: credential.credential.id, providerId: credential.credential.providerId },
    masterKeyBase64,
  );
}
