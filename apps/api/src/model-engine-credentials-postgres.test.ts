import test, { after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

/**
 * PostgreSQL integration coverage for the BYOK credential store.
 *
 * These assertions exist because the store had only been exercised against
 * SQLite: the partial unique indexes and the nullable replay columns added by
 * `0065_model_engine_credential_security.sql`, and the `0066_model_engine_requests`
 * journal, are PostgreSQL-only behaviour.
 *
 * Scope: the store module is called directly. No HTTP route is exercised, so
 * `app.ts` is not imported. Every test creates its own user and provider id so
 * it neither depends on ordering nor collides with `aee-postgres.test.ts`,
 * `rate-limit-postgres.test.ts` or a concurrent CI process.
 */

const databaseUrl = process.env.TEST_DATABASE_URL;
if (databaseUrl) {
  process.env.DB_DRIVER = "postgres";
  process.env.DATABASE_URL = databaseUrl;
  process.env.APP_ENV = "test";
  process.env.NODE_ENV = "test";
  process.env.EXPOSE_DEV_AUTH_TOKENS = "true";
  process.env.ALLOW_PAID_GPU_EXECUTION ??= "false";
  process.env.AXYRON_MODEL_ENGINE_ENABLED = "true";
  process.env.AXYRON_MODEL_ENGINE_BYOK_ENABLED = "true";
  // Test-only deterministic key; never a real credential master key.
  process.env.MODEL_ENGINE_CREDENTIALS_KEY = Buffer.alloc(32, 29).toString("base64");
  process.env.MODEL_ENGINE_CREDENTIALS_KEY_VERSION = "v1";
}

const skipReason: string | false = databaseUrl ? false : "TEST_DATABASE_URL is not set";

const { initState, closeState, state } = databaseUrl
  ? await import("./lib/state.ts")
  : { initState: async () => {}, closeState: async () => {}, state: null as never };

// Safe to import without a database: the module only resolves the runtime lazily.
const store = await import("./lib/model-engine-credentials-store.ts");

interface TestUser {
  userId: string;
  email: string;
}

/**
 * Insert a synthetic user directly. Registering through the HTTP API would pull
 * in the full auth surface, which is unrelated to the store contract under test.
 */
async function insertTestUser(label: string): Promise<TestUser> {
  const userId = randomUUID();
  const email = `byok-pg-${label}-${randomUUID()}@test.local`;
  await state.pg.query(
    `INSERT INTO users
       (id,email,password_hash,role,status,email_verified_at,terms_accepted_at,created_at,updated_at)
     VALUES ($1,$2,$3,'user','active',now(),now(),now(),now())`,
    [userId, email, "test-only-placeholder-not-a-real-hash"],
  );
  return { userId, email };
}

/** Remove only rows owned by the synthetic user created for one test. */
async function cleanupUser(userId: string): Promise<void> {
  if (!databaseUrl) return;
  const pg = state.pg;
  await pg.query("DELETE FROM model_engine_requests WHERE user_id=$1", [userId]).catch(() => {});
  await pg.query("DELETE FROM model_engine_credentials WHERE user_id=$1", [userId]).catch(() => {});
  await pg.query("DELETE FROM audit_log WHERE actor_user_id=$1", [userId]).catch(() => {});
  await pg.query("DELETE FROM users WHERE id=$1", [userId]).catch(() => {});
}

function uniqueProvider(label: string): string {
  return `prov-${label}-${randomUUID().slice(0, 8)}`;
}

function uniqueKey(label: string): string {
  return `idem-${label}-${randomUUID()}`;
}

function uniqueSecret(label: string): string {
  return `sk-test-${label}-${randomUUID()}`;
}

function expectStoreError(code: string) {
  return (error: unknown): boolean => {
    assert.ok(
      error instanceof store.ModelEngineCredentialStoreError,
      `expected ModelEngineCredentialStoreError(${code}), got ${String(error)}`,
    );
    assert.equal(error.code, code);
    return true;
  };
}

async function expectPgError(
  run: () => Promise<unknown>,
  expected: { code: string; constraint?: string | RegExp },
): Promise<void> {
  try {
    await run();
  } catch (error: any) {
    assert.equal(error?.code, expected.code, `unexpected PostgreSQL error: ${error?.message ?? error}`);
    if (expected.constraint !== undefined) {
      const constraint = String(error?.constraint ?? "");
      if (typeof expected.constraint === "string") {
        assert.equal(constraint, expected.constraint);
      } else {
        assert.match(constraint, expected.constraint);
      }
    }
    return;
  }
  assert.fail(`expected PostgreSQL error ${expected.code}, but the statement succeeded`);
}

function assertNoSecretMaterial(serialized: string, secret: string): void {
  assert.equal(serialized.includes(secret), false, "serialized credential leaked the plaintext secret");
  for (const forbidden of ["ciphertext", "nonce", "authTag", "auth_tag", "request_hash", "secret_fingerprint"]) {
    assert.equal(serialized.includes(forbidden), false, `serialized credential leaked ${forbidden}`);
  }
}

test("creates a PostgreSQL credential that decrypts and lists metadata only", { skip: skipReason }, async () => {
  await initState();
  const user = await insertTestUser("create");
  try {
    const providerId = uniqueProvider("create");
    const secret = uniqueSecret("create");
    const idempotencyKey = uniqueKey("create");

    const created = await store.createCredential({
      userId: user.userId,
      providerId,
      label: "Primary",
      secret,
      idempotencyKey,
    });
    assert.equal(created.idempotentReplay, false);
    assert.equal(created.credential.providerId, providerId);
    assert.equal(created.credential.status, "active");
    assert.equal(created.credential.keyVersion, "v1");
    assert.equal(created.credential.lastValidatedAt, null);
    assert.equal(created.credential.revokedAt, null);
    assert.equal(typeof created.credential.fingerprint, "string");
    assert.equal(created.credential.fingerprint!.length, 8, "only the fingerprint prefix may be exposed");

    // The stored secret is ciphertext, and the full digest stays in the row.
    const row = await state.pg.query(
      `SELECT ciphertext, secret_fingerprint, request_hash, idempotency_key
       FROM model_engine_credentials WHERE id=$1 AND user_id=$2`,
      [created.credential.id, user.userId],
    );
    assert.equal(row.rows.length, 1);
    assert.notEqual(row.rows[0].ciphertext, secret);
    assert.equal(row.rows[0].ciphertext.includes(secret), false);
    assert.equal(row.rows[0].secret_fingerprint.length, 32);
    assert.equal(row.rows[0].secret_fingerprint.startsWith(created.credential.fingerprint!), true);
    assert.equal(typeof row.rows[0].request_hash, "string");
    assert.equal(row.rows[0].idempotency_key, idempotencyKey);

    const active = await store.getActiveCredentialForUse({
      userId: user.userId,
      credentialId: created.credential.id,
      providerId,
    });
    assert.equal(active.credential.id, created.credential.id);
    assert.equal(store.decryptActiveCredentialSecret(active, user.userId), secret);

    // The AAD binds the context: another user cannot decrypt the same row.
    assert.throws(
      () => store.decryptActiveCredentialSecret(active, randomUUID()),
      /model_engine_credential_decryption_failed/,
    );
    // A mismatched provider is indistinguishable from a missing credential.
    await assert.rejects(
      () => store.getActiveCredentialForUse({
        userId: user.userId,
        credentialId: created.credential.id,
        providerId: uniqueProvider("other"),
      }),
      expectStoreError("credential_not_available"),
    );

    const listed = await store.listCredentials(user.userId);
    assert.equal(listed.length, 1);
    assert.deepEqual(
      Object.keys(listed[0]).sort(),
      [
        "accountLabel", "createdAt", "fingerprint", "id", "keyVersion", "label",
        "lastValidatedAt", "providerId", "revokedAt", "status", "updatedAt",
      ].sort(),
    );
    assertNoSecretMaterial(JSON.stringify(listed), secret);
    assert.equal((await store.listCredentials(user.userId, "revoked")).length, 0);
  } finally {
    await cleanupUser(user.userId);
  }
});

test("PostgreSQL idempotency replays the row and rejects a divergent payload", { skip: skipReason }, async () => {
  await initState();
  const user = await insertTestUser("idempotency");
  try {
    const providerId = uniqueProvider("idem");
    const secret = uniqueSecret("idem");
    const payload = {
      userId: user.userId,
      providerId,
      label: "Idempotent",
      secret,
      idempotencyKey: uniqueKey("idem"),
    };

    const first = await store.createCredential(payload);
    assert.equal(first.idempotentReplay, false);

    const replay = await store.createCredential(payload);
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.credential.id, first.credential.id);

    await assert.rejects(
      () => store.createCredential({ ...payload, secret: uniqueSecret("idem-different") }),
      expectStoreError("idempotency_key_reused_with_different_request"),
    );
    await assert.rejects(
      () => store.createCredential({ ...payload, label: "Renamed" }),
      expectStoreError("idempotency_key_reused_with_different_request"),
    );

    // A different key for the same provider hits the partial active index path.
    await assert.rejects(
      () => store.createCredential({ ...payload, idempotencyKey: uniqueKey("idem-second") }),
      expectStoreError("credential_already_exists_for_provider"),
    );

    const count = await state.pg.query(
      "SELECT count(*) AS count FROM model_engine_credentials WHERE user_id=$1",
      [user.userId],
    );
    assert.equal(Number(count.rows[0].count), 1, "failed attempts must not insert rows");
  } finally {
    await cleanupUser(user.userId);
  }
});

test("migration 0065 constraints are enforced by PostgreSQL itself", { skip: skipReason }, async () => {
  await initState();
  const user = await insertTestUser("constraints");
  try {
    const providerId = uniqueProvider("constraints");
    const idempotencyKey = uniqueKey("constraints");
    const created = await store.createCredential({
      userId: user.userId,
      providerId,
      label: "Constraints",
      secret: uniqueSecret("constraints"),
      idempotencyKey,
    });

    const columns = await state.pg.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema=current_schema() AND table_name='model_engine_credentials'`,
    );
    const columnNames = columns.rows.map((r: any) => String(r.column_name));
    for (const required of ["idempotency_key", "request_hash", "secret_fingerprint", "account_label"]) {
      assert.equal(columnNames.includes(required), true, `0065 column ${required} is missing`);
    }

    const indexes = await state.pg.query(
      `SELECT indexname FROM pg_indexes
       WHERE schemaname=current_schema() AND tablename='model_engine_credentials'`,
    );
    const indexNames = indexes.rows.map((r: any) => String(r.indexname));
    assert.equal(indexNames.includes("model_engine_credentials_active_provider_unique"), true);
    assert.equal(indexNames.includes("model_engine_credentials_idempotency_unique"), true);

    // A second active row for the same (user, provider) is rejected by the index,
    // bypassing the store's pre-check entirely.
    await expectPgError(
      () => state.pg.query(
        `INSERT INTO model_engine_credentials
           (id,user_id,provider_id,label,ciphertext,nonce,auth_tag,key_version,status,created_at,updated_at)
         SELECT $1,user_id,provider_id,label,ciphertext,nonce,auth_tag,key_version,'active',created_at,updated_at
         FROM model_engine_credentials WHERE id=$2`,
        [randomUUID(), created.credential.id],
      ),
      { code: "23505", constraint: "model_engine_credentials_active_provider_unique" },
    );

    // A second row with the same (user, idempotency key) is rejected too. A
    // revoked row on another provider is used so only the idempotency index can fire.
    await expectPgError(
      () => state.pg.query(
        `INSERT INTO model_engine_credentials
           (id,user_id,provider_id,label,ciphertext,nonce,auth_tag,key_version,status,created_at,updated_at,idempotency_key)
         VALUES ($1,$2,$3,'Duplicate','ciphertext','nonce','tag','v1','revoked',$4,$4,$5)`,
        [randomUUID(), user.userId, uniqueProvider("other"), Date.now(), idempotencyKey],
      ),
      { code: "23505", constraint: "model_engine_credentials_idempotency_unique" },
    );

    const activeCount = await state.pg.query(
      `SELECT count(*) AS count FROM model_engine_credentials
       WHERE user_id=$1 AND provider_id=$2 AND status='active'`,
      [user.userId, providerId],
    );
    assert.equal(Number(activeCount.rows[0].count), 1);
  } finally {
    await cleanupUser(user.userId);
  }
});

test("rotation leaves a single active credential and clears the previous replay columns", { skip: skipReason }, async () => {
  await initState();
  const user = await insertTestUser("rotate");
  try {
    const providerId = uniqueProvider("rotate");
    const firstSecret = uniqueSecret("rotate-first");
    const secondSecret = uniqueSecret("rotate-second");

    const original = await store.createCredential({
      userId: user.userId,
      providerId,
      label: "Rotate",
      secret: firstSecret,
      idempotencyKey: uniqueKey("rotate-create"),
    });
    const originalRow = await state.pg.query(
      "SELECT ciphertext FROM model_engine_credentials WHERE id=$1",
      [original.credential.id],
    );

    const rotateKey = uniqueKey("rotate");
    const rotated = await store.rotateCredential({
      userId: user.userId,
      credentialId: original.credential.id,
      secret: secondSecret,
      idempotencyKey: rotateKey,
    });
    assert.equal(rotated.idempotentReplay, false);
    assert.equal(rotated.rotatedFrom, original.credential.id);
    assert.notEqual(rotated.credential.id, original.credential.id);
    assert.equal(rotated.credential.status, "active");

    const rows = await state.pg.query(
      `SELECT id,status,revoked_at,ciphertext,secret_fingerprint,request_hash
       FROM model_engine_credentials WHERE user_id=$1 AND provider_id=$2 ORDER BY created_at`,
      [user.userId, providerId],
    );
    assert.equal(rows.rows.length, 2);
    const previous = rows.rows.find((r: any) => r.id === original.credential.id);
    const current = rows.rows.find((r: any) => r.id === rotated.credential.id);
    assert.ok(previous && current, "both the revoked and the new credential must exist");
    assert.equal(previous.status, "revoked");
    assert.equal(typeof Number(previous.revoked_at), "number");
    assert.equal(previous.secret_fingerprint, null);
    assert.equal(previous.request_hash, null);
    assert.notEqual(previous.ciphertext, originalRow.rows[0].ciphertext, "the old ciphertext must be shredded");
    assert.equal(current.status, "active");

    const activeRows = await state.pg.query(
      `SELECT count(*) AS count FROM model_engine_credentials
       WHERE user_id=$1 AND provider_id=$2 AND status='active'`,
      [user.userId, providerId],
    );
    assert.equal(Number(activeRows.rows[0].count), 1);

    await assert.rejects(
      () => store.getActiveCredentialForUse({
        userId: user.userId,
        credentialId: original.credential.id,
        providerId,
      }),
      expectStoreError("credential_not_available"),
    );
    const active = await store.getActiveCredentialForUse({
      userId: user.userId,
      credentialId: rotated.credential.id,
      providerId,
    });
    assert.equal(store.decryptActiveCredentialSecret(active, user.userId), secondSecret);

    // Replaying the same rotation returns the same new row and resolves the origin.
    const replay = await store.rotateCredential({
      userId: user.userId,
      credentialId: original.credential.id,
      secret: secondSecret,
      idempotencyKey: rotateKey,
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.credential.id, rotated.credential.id);
    assert.equal(replay.rotatedFrom, original.credential.id);

    await assert.rejects(
      () => store.rotateCredential({
        userId: user.userId,
        credentialId: original.credential.id,
        secret: uniqueSecret("rotate-divergent"),
        idempotencyKey: rotateKey,
      }),
      expectStoreError("idempotency_key_reused_with_different_request"),
    );
    await assert.rejects(
      () => store.rotateCredential({
        userId: user.userId,
        credentialId: original.credential.id,
        secret: uniqueSecret("rotate-revoked"),
        idempotencyKey: uniqueKey("rotate-revoked"),
      }),
      expectStoreError("credential_not_available"),
    );
  } finally {
    await cleanupUser(user.userId);
  }
});

test("revocation is idempotent, shreds the secret and blocks replay and validation", { skip: skipReason }, async () => {
  await initState();
  const user = await insertTestUser("revoke");
  try {
    const providerId = uniqueProvider("revoke");
    const secret = uniqueSecret("revoke");
    const idempotencyKey = uniqueKey("revoke");

    const created = await store.createCredential({
      userId: user.userId,
      providerId,
      label: "Revoke",
      secret,
      idempotencyKey,
    });
    const before = await state.pg.query(
      "SELECT ciphertext,nonce,auth_tag FROM model_engine_credentials WHERE id=$1",
      [created.credential.id],
    );

    const first = await store.revokeCredential({ userId: user.userId, credentialId: created.credential.id });
    assert.equal(first.revokedNow, true);
    assert.equal(first.credential.status, "revoked");

    const second = await store.revokeCredential({ userId: user.userId, credentialId: created.credential.id });
    assert.equal(second.revokedNow, false);
    assert.equal(second.credential.status, "revoked");

    const revokedRow = await state.pg.query(
      `SELECT status,revoked_at,ciphertext,nonce,auth_tag,secret_fingerprint,request_hash
       FROM model_engine_credentials WHERE id=$1`,
      [created.credential.id],
    );
    assert.equal(revokedRow.rows[0].status, "revoked");
    assert.equal(typeof Number(revokedRow.rows[0].revoked_at), "number");
    assert.equal(revokedRow.rows[0].secret_fingerprint, null);
    assert.equal(revokedRow.rows[0].request_hash, null);
    assert.notEqual(revokedRow.rows[0].ciphertext, before.rows[0].ciphertext);
    assert.notEqual(revokedRow.rows[0].nonce, before.rows[0].nonce);
    assert.notEqual(revokedRow.rows[0].auth_tag, before.rows[0].auth_tag);

    // Exactly one audit row: the second revoke must not duplicate it.
    const revokedAudits = await state.pg.query(
      `SELECT count(*) AS count FROM audit_log
       WHERE actor_user_id=$1 AND action='model_engine.credential.revoked' AND target_id=$2`,
      [user.userId, created.credential.id],
    );
    assert.equal(Number(revokedAudits.rows[0].count), 1);

    await assert.rejects(
      () => store.createCredential({
        userId: user.userId,
        providerId,
        label: "Revoke",
        secret,
        idempotencyKey,
      }),
      expectStoreError("credential_revoked_replay"),
    );
    await assert.rejects(
      () => store.recordCredentialValidation({
        userId: user.userId,
        credentialId: created.credential.id,
        valid: true,
      }),
      expectStoreError("credential_not_available"),
    );
    await assert.rejects(
      () => store.getActiveCredentialForUse({
        userId: user.userId,
        credentialId: created.credential.id,
        providerId,
      }),
      expectStoreError("credential_not_available"),
    );

    assert.equal((await store.listCredentials(user.userId, "active")).length, 0);
    assert.equal((await store.listCredentials(user.userId, "revoked")).length, 1);

    // The partial index only constrains active rows: a fresh credential for the
    // same provider is allowed once the previous one is revoked.
    const replacement = await store.createCredential({
      userId: user.userId,
      providerId,
      label: "Replacement",
      secret: uniqueSecret("revoke-replacement"),
      idempotencyKey: uniqueKey("revoke-replacement"),
    });
    assert.equal(replacement.credential.status, "active");

    const counts = await state.pg.query(
      `SELECT count(*) FILTER (WHERE status='active') AS active,
              count(*) FILTER (WHERE status='revoked') AS revoked
       FROM model_engine_credentials WHERE user_id=$1 AND provider_id=$2`,
      [user.userId, providerId],
    );
    assert.equal(Number(counts.rows[0].active), 1);
    assert.equal(Number(counts.rows[0].revoked), 1);
  } finally {
    await cleanupUser(user.userId);
  }
});

test("validation updates only the active credential and audits without secret material", { skip: skipReason }, async () => {
  await initState();
  const user = await insertTestUser("validate");
  try {
    const providerId = uniqueProvider("validate");
    const secret = uniqueSecret("validate");
    const created = await store.createCredential({
      userId: user.userId,
      providerId,
      label: "Validate",
      secret,
      idempotencyKey: uniqueKey("validate"),
    });
    assert.equal(created.credential.lastValidatedAt, null);

    const accountLabel = `acct-${randomUUID().slice(0, 8)}`;
    const validated = await store.recordCredentialValidation({
      userId: user.userId,
      credentialId: created.credential.id,
      valid: true,
      accountLabel,
    });
    assert.equal(typeof validated.lastValidatedAt, "number");
    assert.equal(validated.accountLabel, accountLabel);
    assert.equal(validated.status, "active");

    const stored = await state.pg.query(
      "SELECT last_validated_at,account_label,ciphertext FROM model_engine_credentials WHERE id=$1",
      [created.credential.id],
    );
    assert.equal(typeof Number(stored.rows[0].last_validated_at), "number");
    assert.equal(stored.rows[0].account_label, accountLabel);

    const audits = await state.pg.query(
      `SELECT action,target_type,meta_json FROM audit_log
       WHERE actor_user_id=$1 AND target_id=$2 ORDER BY created_at`,
      [user.userId, created.credential.id],
    );
    const successAudit = audits.rows.find((r: any) => r.action === "model_engine.credential.validated");
    assert.ok(successAudit, "a validated audit row must exist");
    assert.equal(successAudit.target_type, "model_engine_credential");
    const meta = successAudit.meta_json as Record<string, unknown>;
    assert.equal(meta.providerId, providerId);
    assert.equal(meta.outcome, "succeeded");
    assert.equal(typeof meta.fingerprintPrefix, "string");
    assert.equal(String(meta.fingerprintPrefix).length, 8);
    assert.deepEqual(
      Object.keys(meta).sort(),
      ["fingerprintPrefix", "keyVersion", "label", "outcome", "providerId"],
    );
    const serializedAudits = JSON.stringify(audits.rows.map((r: any) => r.meta_json));
    assert.equal(serializedAudits.includes(secret), false, "audit metadata leaked the secret");
    for (const forbidden of ["ciphertext", "nonce", "authTag", "auth_tag"]) {
      assert.equal(serializedAudits.includes(forbidden), false, `audit metadata leaked ${forbidden}`);
    }

    // A failed validation records its own outcome and keeps the existing label.
    const failed = await store.recordCredentialValidation({
      userId: user.userId,
      credentialId: created.credential.id,
      valid: false,
    });
    assert.equal(failed.accountLabel, accountLabel);
    assert.equal(
      failed.lastValidatedAt! >= validated.lastValidatedAt!,
      true,
      "last_validated_at must be monotonic across validations",
    );
    const failedAudit = await state.pg.query(
      `SELECT meta_json FROM audit_log
       WHERE actor_user_id=$1 AND action='model_engine.credential.validation_failed' AND target_id=$2`,
      [user.userId, created.credential.id],
    );
    assert.equal(failedAudit.rows.length, 1);
    assert.equal((failedAudit.rows[0].meta_json as Record<string, unknown>).outcome, "failed");
    assert.equal(JSON.stringify(failedAudit.rows[0].meta_json).includes(secret), false);
  } finally {
    await cleanupUser(user.userId);
  }
});

test("migration 0066 creates a usable request journal with its constraints", { skip: skipReason }, async () => {
  await initState();
  const user = await insertTestUser("journal");
  try {
    const columns = await state.pg.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema=current_schema() AND table_name='model_engine_requests'`,
    );
    const columnNames = columns.rows.map((r: any) => String(r.column_name)).sort();
    assert.deepEqual(
      columnNames,
      [
        "access_mode", "assistant_message_id", "completed_at", "conversation_id", "created_at",
        "credential_id", "error_code", "id", "idempotency_key", "model_id", "provider_id",
        "provider_request_id", "quota_reservation_id", "request_hash", "status", "updated_at",
        "usage_json", "user_id",
      ].sort(),
    );

    const indexes = await state.pg.query(
      `SELECT indexname FROM pg_indexes
       WHERE schemaname=current_schema() AND tablename='model_engine_requests'`,
    );
    const indexNames = indexes.rows.map((r: any) => String(r.indexname));
    assert.equal(indexNames.includes("model_engine_requests_user_created_idx"), true);
    assert.equal(indexNames.includes("model_engine_requests_status_created_idx"), true);

    const idempotencyKey = uniqueKey("journal");
    const now = Date.now();
    await state.pg.query(
      `INSERT INTO model_engine_requests
         (id,user_id,provider_id,model_id,access_mode,idempotency_key,request_hash,status,created_at,updated_at)
       VALUES ($1,$2,$3,$4,'byok',$5,$6,'reserved',$7,$7)`,
      [randomUUID(), user.userId, uniqueProvider("journal"), "test-model", idempotencyKey, "hash-1", now],
    );

    // UNIQUE (user_id, idempotency_key) is enforced by the table itself.
    await expectPgError(
      () => state.pg.query(
        `INSERT INTO model_engine_requests
           (id,user_id,provider_id,model_id,access_mode,idempotency_key,request_hash,status,created_at,updated_at)
         VALUES ($1,$2,$3,$4,'byok',$5,$6,'reserved',$7,$7)`,
        [randomUUID(), user.userId, uniqueProvider("journal-other"), "test-model", idempotencyKey, "hash-2", now],
      ),
      { code: "23505", constraint: /user_id.*idempotency_key/ },
    );

    // access_mode CHECK constraint.
    await expectPgError(
      () => state.pg.query(
        `INSERT INTO model_engine_requests
           (id,user_id,provider_id,model_id,access_mode,idempotency_key,request_hash,status,created_at,updated_at)
         VALUES ($1,$2,$3,$4,'bogus',$5,$6,'reserved',$7,$7)`,
        [randomUUID(), user.userId, uniqueProvider("journal-check"), "test-model", uniqueKey("journal-check"), "hash-3", now],
      ),
      { code: "23514" },
    );

    // user_id stays a real foreign key even though credential_id does not.
    await expectPgError(
      () => state.pg.query(
        `INSERT INTO model_engine_requests
           (id,user_id,provider_id,model_id,access_mode,idempotency_key,request_hash,status,created_at,updated_at)
         VALUES ($1,$2,$3,$4,'byok',$5,$6,'reserved',$7,$7)`,
        [randomUUID(), randomUUID(), uniqueProvider("journal-fk"), "test-model", uniqueKey("journal-fk"), "hash-4", now],
      ),
      { code: "23503" },
    );

    const rows = await state.pg.query(
      "SELECT count(*) AS count FROM model_engine_requests WHERE user_id=$1",
      [user.userId],
    );
    assert.equal(Number(rows.rows[0].count), 1, "only the accepted journal row may remain");
  } finally {
    await cleanupUser(user.userId);
  }
});

after(async () => {
  if (databaseUrl) await closeState();
});
