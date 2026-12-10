import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { closeState, initState, state } from "./state.ts";
import { decryptProviderCredentialSecret } from "./model-engine-credentials.ts";
import {
  createCredential,
  decryptActiveCredentialSecret,
  getActiveCredentialForUse,
  listCredentials,
  recordCredentialValidation,
  revokeCredential,
  rotateCredential,
} from "./model-engine-credentials-store.ts";
import { MODEL_ENGINE_CREDENTIAL_AUDIT_TARGET, appendModelEngineCredentialAuditSqlite } from "./model-engine-audit.ts";

const MASTER_KEY = Buffer.alloc(32, 21).toString("base64");
const USER_A = "cred-user-a";
const USER_B = "cred-user-b";

let directory: string;

/** Async variant of the env scoping helper: restores every key afterwards. */
async function withEnv(
  values: Record<string, string | undefined>,
  fn: () => Promise<void>,
): Promise<void> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(values)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    await fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function auditRows(userId: string) {
  return state.sqlite.prepare(
    "SELECT action,target_type,target_id,meta_json FROM audit_log WHERE actor_user_id=? AND target_type=? ORDER BY rowid",
  ).all(userId, MODEL_ENGINE_CREDENTIAL_AUDIT_TARGET) as Array<{
    action: string; target_type: string; target_id: string; meta_json: string;
  }>;
}

function credentialRow(credentialId: string) {
  return state.sqlite.prepare(
    "SELECT * FROM model_engine_credentials WHERE id=?",
  ).get(credentialId) as any;
}

before(async () => {
  directory = mkdtempSync(path.join(tmpdir(), "axyron-model-engine-cred-"));
  process.env.DB_DRIVER = "sqlite";
  delete process.env.DATABASE_URL;
  process.env.DATABASE_PATH = path.join(directory, "test.sqlite");
  process.env.MODEL_ENGINE_CREDENTIALS_KEY = MASTER_KEY;
  process.env.MODEL_ENGINE_CREDENTIALS_KEY_VERSION = "v1";
  await initState();
  const insertUser = state.sqlite.prepare(
    "INSERT INTO users(id,email,password_hash,terms_accepted_at,created_at,updated_at) VALUES(?,?,?,?,?,?)",
  );
  const now = Date.now();
  insertUser.run(USER_A, "cred-a@example.test", "test-hash", now, now, now);
  insertUser.run(USER_B, "cred-b@example.test", "test-hash", now, now, now);
});

after(async () => {
  delete process.env.MODEL_ENGINE_CREDENTIALS_KEY;
  delete process.env.MODEL_ENGINE_CREDENTIALS_KEY_VERSION;
  await closeState();
  rmSync(directory, { recursive: true, force: true });
});

test("createCredential stores encrypted material and only safe metadata is listed", async () => {
  const secret = "sk-test-openrouter-aaaaaaaa"; // gitleaks:allow
  const result = await createCredential({
    userId: USER_A,
    providerId: "openrouter",
    label: "Primary",
    secret,
    idempotencyKey: "idem-create-0001",
  });
  assert.equal(result.idempotentReplay, false);
  const meta = result.credential;
  assert.equal(meta.providerId, "openrouter");
  assert.equal(meta.label, "Primary");
  assert.equal(meta.status, "active");
  assert.equal(meta.keyVersion, "v1");
  assert.equal(meta.accountLabel, null);
  assert.equal(meta.lastValidatedAt, null);
  assert.equal(meta.revokedAt, null);
  assert.match(meta.fingerprint ?? "", /^[0-9a-f]{8}$/);

  // No secret material in the returned metadata.
  const serialized = JSON.stringify(meta);
  assert.equal(serialized.includes(secret), false);
  for (const forbidden of ["ciphertext", "nonce", "authTag", "auth_tag", "secret"]) {
    assert.equal(serialized.includes(forbidden), false, `metadata leaked ${forbidden}`);
  }

  // The stored row holds ciphertext, never the plaintext secret.
  const row = credentialRow(meta.id);
  assert.notEqual(row.ciphertext, secret);
  assert.equal(String(row.ciphertext).includes(secret), false);

  // Resolved material decrypts only for the right owner/provider.
  const active = await getActiveCredentialForUse({
    userId: USER_A, credentialId: meta.id, providerId: "openrouter",
  });
  assert.equal(decryptActiveCredentialSecret(active, USER_A), secret);

  // Listing returns safe metadata only.
  const listed = await listCredentials(USER_A);
  const listedForProvider = listed.filter((item) => item.providerId === "openrouter");
  assert.equal(listedForProvider.length, 1);
  assert.equal(JSON.stringify(listed).includes(secret), false);
  assert.equal(JSON.stringify(listed).includes(String(row.ciphertext)), false);

  const created = auditRows(USER_A).filter((entry) => entry.target_id === meta.id);
  assert.equal(created.length, 1);
  assert.equal(created[0].action, "model_engine.credential.created");
  assert.equal(created[0].meta_json.includes(secret), false);
  assert.equal(created[0].meta_json.includes(String(row.ciphertext)), false);
});

test("user B cannot list, resolve, revoke or rotate user A's credential", async () => {
  const secret = "sk-test-groq-bbbbbbbb"; // gitleaks:allow
  const created = await createCredential({
    userId: USER_A,
    providerId: "groq",
    label: "A only",
    secret,
    idempotencyKey: "idem-isolation-0001",
  });
  const credentialId = created.credential.id;

  const userBList = await listCredentials(USER_B);
  assert.equal(userBList.some((item) => item.id === credentialId), false);

  await assert.rejects(
    () => getActiveCredentialForUse({ userId: USER_B, credentialId, providerId: "groq" }),
    /credential_not_available/,
  );
  await assert.rejects(
    () => revokeCredential({ userId: USER_B, credentialId }),
    /credential_not_available/,
  );
  await assert.rejects(
    () => rotateCredential({
      userId: USER_B, credentialId, secret: "sk-test-groq-rotated", idempotencyKey: "idem-isolation-0002", // gitleaks:allow
    }),
    /credential_not_available/,
  );

  // A credential resolved correctly cannot be decrypted by a different user.
  const active = await getActiveCredentialForUse({ userId: USER_A, credentialId, providerId: "groq" });
  assert.throws(() => decryptActiveCredentialSecret(active, USER_B), /decryption_failed/);
});

test("idempotent replay returns the same credential and rejects a divergent request", async () => {
  const input = {
    userId: USER_A,
    providerId: "nvidia",
    label: "Replay label",
    secret: "sk-test-nvidia-cccccccc", // gitleaks:allow
    idempotencyKey: "idem-replay-0001",
  } as const;
  const first = await createCredential(input);
  const replay = await createCredential(input);
  assert.equal(first.idempotentReplay, false);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.credential.id, first.credential.id);

  await assert.rejects(
    () => createCredential({ ...input, label: "Different label" }),
    /idempotency_key_reused_with_different_request/,
  );
  // A replay cannot silently change the provider either.
  await assert.rejects(
    () => createCredential({ ...input, providerId: "openai" }),
    /idempotency_key_reused_with_different_request/,
  );
  // ALTO-1: a replay with the same key but a different secret must not return
  // the previously stored secret as a successful idempotent replay.
  await assert.rejects(
    () => createCredential({ ...input, secret: "sk-test-nvidia-different" }), // gitleaks:allow
    /idempotency_key_reused_with_different_request/,
  );
});

test("a second active credential for the same user and provider is rejected", async () => {
  await createCredential({
    userId: USER_A,
    providerId: "mistral",
    label: "First",
    secret: "sk-test-mistral-dddddddd", // gitleaks:allow
    idempotencyKey: "idem-conflict-0001",
  });
  await assert.rejects(
    () => createCredential({
      userId: USER_A,
      providerId: "mistral",
      label: "Second",
      secret: "sk-test-mistral-eeeeeeee", // gitleaks:allow
      idempotencyKey: "idem-conflict-0002",
    }),
    /credential_already_exists_for_provider/,
  );
  const active = (await listCredentials(USER_A, "active")).filter((item) => item.providerId === "mistral");
  assert.equal(active.length, 1);
});

test("rotation leaves exactly one active credential and crypto-shreds the previous one", async () => {
  const oldSecret = "sk-test-cohere-oldffffff"; // gitleaks:allow
  const created = await createCredential({
    userId: USER_A,
    providerId: "cohere",
    label: "Cohere old",
    secret: oldSecret,
    idempotencyKey: "idem-rotate-old-0001",
  });
  const oldId = created.credential.id;
  const oldRowBefore = credentialRow(oldId);

  const newSecret = "sk-test-cohere-newggggggg"; // gitleaks:allow
  const rotated = await rotateCredential({
    userId: USER_A,
    credentialId: oldId,
    secret: newSecret,
    idempotencyKey: "idem-rotate-new-0001",
  });
  assert.equal(rotated.idempotentReplay, false);
  assert.equal(rotated.rotatedFrom, oldId);
  assert.notEqual(rotated.credential.id, oldId);
  assert.equal(rotated.credential.status, "active");
  assert.equal(rotated.credential.label, "Cohere old");

  // Exactly one active row for the provider; the old row is revoked.
  const all = await listCredentials(USER_A);
  const activeForProvider = all.filter((item) => item.providerId === "cohere" && item.status === "active");
  assert.equal(activeForProvider.length, 1);
  assert.equal(activeForProvider[0].id, rotated.credential.id);
  const oldMeta = all.find((item) => item.id === oldId);
  assert.equal(oldMeta?.status, "revoked");
  assert.notEqual(oldMeta?.revokedAt, null);
  // MEDIO-2: the fingerprint is not exposed after revocation.
  assert.equal(oldMeta?.fingerprint, null);

  // Old material was shredded: values changed and can no longer be decrypted.
  const oldRowAfter = credentialRow(oldId);
  assert.notEqual(oldRowAfter.ciphertext, oldRowBefore.ciphertext);
  assert.notEqual(oldRowAfter.nonce, oldRowBefore.nonce);
  assert.notEqual(oldRowAfter.auth_tag, oldRowBefore.auth_tag);
  // MEDIO-2: secret fingerprint and request hash are cleared on revocation.
  assert.equal(oldRowAfter.secret_fingerprint, null);
  assert.equal(oldRowAfter.request_hash, null);
  assert.throws(
    () => decryptProviderCredentialSecret(
      {
        ciphertext: String(oldRowAfter.ciphertext),
        nonce: String(oldRowAfter.nonce),
        authTag: String(oldRowAfter.auth_tag),
        keyVersion: String(oldRowAfter.key_version),
      },
      { userId: USER_A, credentialId: oldId, providerId: "cohere" },
      MASTER_KEY,
    ),
    /decryption_failed/,
  );

  // The new active credential is usable and decrypts to the new secret.
  const newActive = await getActiveCredentialForUse({
    userId: USER_A, credentialId: rotated.credential.id, providerId: "cohere",
  });
  assert.equal(decryptActiveCredentialSecret(newActive, USER_A), newSecret);

  // Replaying the same rotation key is idempotent.
  const replay = await rotateCredential({
    userId: USER_A,
    credentialId: oldId,
    secret: newSecret,
    idempotencyKey: "idem-rotate-new-0001",
  });
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.credential.id, rotated.credential.id);
  assert.equal(replay.rotatedFrom, oldId);

  // Reusing the key with a different label is a different request.
  await assert.rejects(
    () => rotateCredential({
      userId: USER_A,
      credentialId: oldId,
      secret: newSecret,
      label: "Different",
      idempotencyKey: "idem-rotate-new-0001",
    }),
    /idempotency_key_reused_with_different_request/,
  );
  // ALTO-1: reusing the rotation key with a different secret is also rejected.
  await assert.rejects(
    () => rotateCredential({
      userId: USER_A,
      credentialId: oldId,
      secret: "sk-test-cohere-different", // gitleaks:allow
      idempotencyKey: "idem-rotate-new-0001",
    }),
    /idempotency_key_reused_with_different_request/,
  );
});

test("a revoked credential is not usable and revocation is idempotent", async () => {
  const created = await createCredential({
    userId: USER_A,
    providerId: "openai",
    label: "OpenAI",
    secret: "sk-test-openai-hhhhhhhh", // gitleaks:allow
    idempotencyKey: "idem-revoke-0001",
  });
  const credentialId = created.credential.id;

  const revoked = await revokeCredential({ userId: USER_A, credentialId });
  assert.equal(revoked.revokedNow, true);
  assert.equal(revoked.credential.status, "revoked");
  assert.notEqual(revoked.credential.revokedAt, null);
  // MEDIO-2: no fingerprint remains after revocation.
  assert.equal(revoked.credential.fingerprint, null);
  const shredded = credentialRow(credentialId);
  assert.equal(shredded.secret_fingerprint, null);
  assert.equal(shredded.request_hash, null);

  await assert.rejects(
    () => getActiveCredentialForUse({ userId: USER_A, credentialId, providerId: "openai" }),
    /credential_not_available/,
  );

  // MEDIO-3: a revoked row is not a successful idempotent replay.
  await assert.rejects(
    () => createCredential({
      userId: USER_A,
      providerId: "openai",
      label: "OpenAI",
      secret: "sk-test-openai-hhhhhhhh", // gitleaks:allow
      idempotencyKey: "idem-revoke-0001",
    }),
    /credential_revoked_replay/,
  );

  const again = await revokeCredential({ userId: USER_A, credentialId });
  assert.equal(again.revokedNow, false);
  assert.equal(again.credential.revokedAt, revoked.credential.revokedAt);

  const auditRevoked = auditRows(USER_A).filter(
    (entry) => entry.target_id === credentialId && entry.action === "model_engine.credential.revoked",
  );
  assert.equal(auditRevoked.length, 1, "idempotent revoke must not duplicate audit rows");
});

test("decryptActiveCredentialSecret rejects foreign user and foreign provider", async () => {
  const created = await createCredential({
    userId: USER_A,
    providerId: "togetherai",
    label: "Together",
    secret: "sk-test-together-iiiiiiii", // gitleaks:allow
    idempotencyKey: "idem-aad-0001",
  });
  const active = await getActiveCredentialForUse({
    userId: USER_A, credentialId: created.credential.id, providerId: "togetherai",
  });
  assert.equal(decryptActiveCredentialSecret(active, USER_A), "sk-test-together-iiiiiiii"); // gitleaks:allow
  assert.throws(() => decryptActiveCredentialSecret(active, USER_B), /decryption_failed/);
  // The AAD binds the provider, so a mismatched provider cannot decrypt.
  const foreignProvider = {
    credential: { ...active.credential, providerId: "openrouter" },
    ciphertext: active.ciphertext,
  };
  assert.throws(() => decryptActiveCredentialSecret(foreignProvider, USER_A), /decryption_failed/);
});

test("recordCredentialValidation updates metadata and audits the outcome without secrets", async () => {
  const secret = "sk-test-deepseek-jjjjjjjj"; // gitleaks:allow
  const created = await createCredential({
    userId: USER_A,
    providerId: "deepseek",
    label: "DeepSeek",
    secret,
    idempotencyKey: "idem-validation-0001",
  });
  const credentialId = created.credential.id;

  const validated = await recordCredentialValidation({
    userId: USER_A, credentialId, valid: true, accountLabel: "team-account-1",
  });
  assert.notEqual(validated.lastValidatedAt, null);
  assert.equal(validated.accountLabel, "team-account-1");

  const failed = await recordCredentialValidation({
    userId: USER_A, credentialId, valid: false,
  });
  assert.equal(failed.accountLabel, "team-account-1", "account label is preserved when omitted");
  assert.ok((failed.lastValidatedAt ?? 0) >= (validated.lastValidatedAt ?? 0));

  const audit = auditRows(USER_A).filter((entry) => entry.target_id === credentialId);
  const actions = audit.map((entry) => entry.action);
  assert.deepEqual(actions, [
    "model_engine.credential.created",
    "model_engine.credential.validated",
    "model_engine.credential.validation_failed",
  ]);
  const validatedMeta = JSON.parse(audit[1].meta_json) as Record<string, string>;
  assert.equal(validatedMeta.outcome, "succeeded");
  assert.equal(typeof validatedMeta.fingerprintPrefix, "string");
  assert.equal(validatedMeta.fingerprintPrefix.length, 8);
  const failedMeta = JSON.parse(audit[2].meta_json) as Record<string, string>;
  assert.equal(failedMeta.outcome, "failed");

  for (const entry of audit) {
    assert.equal(entry.meta_json.includes(secret), false);
  }

  // Validation for another user is not allowed.
  await assert.rejects(
    () => recordCredentialValidation({ userId: USER_B, credentialId, valid: true }),
    /credential_not_available/,
  );

  // MEDIO-4: account labels are restricted to the documented character set.
  await assert.rejects(
    () => recordCredentialValidation({
      userId: USER_A, credentialId, valid: true, accountLabel: "bad label!",
    }),
    /invalid_credential_account_label/,
  );

  // MEDIO-4: a revoked credential cannot be validated.
  const revokedTarget = await createCredential({
    userId: USER_A,
    providerId: "azure",
    label: "Azure",
    secret: "sk-test-azure-mmmmmmmm", // gitleaks:allow
    idempotencyKey: "idem-validation-revoked-0001",
  });
  await revokeCredential({ userId: USER_A, credentialId: revokedTarget.credential.id });
  await assert.rejects(
    () => recordCredentialValidation({
      userId: USER_A, credentialId: revokedTarget.credential.id, valid: true,
    }),
    /credential_not_available/,
  );

  // MEDIO-4: audit actions are checked against the runtime allowlist.
  assert.throws(
    () => appendModelEngineCredentialAuditSqlite(state.sqlite, {
      action: "model_engine.credential.bogus",
      actorUserId: USER_A,
      credentialId,
      providerId: "deepseek",
    } as any),
    /invalid_credential_audit_action/,
  );
});

test("ALTO-1: same idempotency key with a different secret is rejected on create", async () => {
  const base = {
    userId: USER_A,
    providerId: "anthropic",
    label: "Anthropic",
    idempotencyKey: "idem-alto1-create-0001",
  };
  await createCredential({ ...base, secret: "sk-test-anthropic-secret-a" }); // gitleaks:allow
  await assert.rejects(
    () => createCredential({ ...base, secret: "sk-test-anthropic-secret-b" }), // gitleaks:allow
    /idempotency_key_reused_with_different_request/,
  );
});

test("ALTO-1: same rotation key with a different secret is rejected", async () => {
  const created = await createCredential({
    userId: USER_A,
    providerId: "bedrock",
    label: "Bedrock",
    secret: "sk-test-bedrock-secret-a", // gitleaks:allow
    idempotencyKey: "idem-alto1-rotate-old-0001",
  });
  await rotateCredential({
    userId: USER_A,
    credentialId: created.credential.id,
    secret: "sk-test-bedrock-secret-b", // gitleaks:allow
    idempotencyKey: "idem-alto1-rotate-new-0001",
  });
  await assert.rejects(
    () => rotateCredential({
      userId: USER_A,
      credentialId: created.credential.id,
      secret: "sk-test-bedrock-secret-c", // gitleaks:allow
      idempotencyKey: "idem-alto1-rotate-new-0001",
    }),
    /idempotency_key_reused_with_different_request/,
  );
});

test("MEDIO-3: creating again with the key of a revoked credential is rejected", async () => {
  const input = {
    userId: USER_A,
    providerId: "vertexai",
    label: "Vertex",
    secret: "sk-test-vertex-secret", // gitleaks:allow
    idempotencyKey: "idem-medio3-0001",
  };
  const created = await createCredential(input);
  await revokeCredential({ userId: USER_A, credentialId: created.credential.id });
  await assert.rejects(
    () => createCredential(input),
    /credential_revoked_replay/,
  );
});

test("MEDIO-4: validation requires an active credential and validated inputs", async () => {
  const active = await createCredential({
    userId: USER_A,
    providerId: "huggingface",
    label: "HF",
    secret: "sk-test-hf-secret", // gitleaks:allow
    idempotencyKey: "idem-medio4-active-0001",
  });
  await assert.rejects(
    () => recordCredentialValidation({
      userId: USER_A,
      credentialId: active.credential.id,
      valid: true,
      accountLabel: "bad label!",
    }),
    /invalid_credential_account_label/,
  );

  const revoked = await createCredential({
    userId: USER_A,
    providerId: "replicate",
    label: "Replicate",
    secret: "sk-test-replicate-secret", // gitleaks:allow
    idempotencyKey: "idem-medio4-revoked-0001",
  });
  await revokeCredential({ userId: USER_A, credentialId: revoked.credential.id });
  await assert.rejects(
    () => recordCredentialValidation({
      userId: USER_A,
      credentialId: revoked.credential.id,
      valid: true,
    }),
    /credential_not_available/,
  );

  assert.throws(
    () => appendModelEngineCredentialAuditSqlite(state.sqlite, {
      action: "model_engine.credential.invalid",
      actorUserId: USER_A,
      credentialId: active.credential.id,
      providerId: "huggingface",
    } as any),
    /invalid_credential_audit_action/,
  );
});

test("audit_log rows for credentials never contain secrets or ciphertext", () => {
  const rows = auditRows(USER_A).concat(auditRows(USER_B));
  assert.ok(rows.length > 0, "expected credential audit rows");
  for (const row of rows) {
    assert.equal(row.target_type, MODEL_ENGINE_CREDENTIAL_AUDIT_TARGET);
    assert.equal(/sk-test-/.test(row.meta_json), false, "audit metadata leaked a secret");
    for (const forbidden of ["ciphertext", "nonce", "authTag", "auth_tag"]) {
      assert.equal(row.meta_json.includes(forbidden), false, `audit metadata leaked ${forbidden}`);
    }
    const parsed = JSON.parse(row.meta_json) as Record<string, unknown>;
    assert.equal(typeof parsed.providerId, "string");
    assert.ok(
      Object.keys(parsed).every((key) =>
        ["providerId", "label", "keyVersion", "fingerprintPrefix", "outcome", "errorCode"].includes(key),
      ),
      `unexpected audit metadata keys: ${Object.keys(parsed).join(",")}`,
    );
  }
});

test("mutations fail closed when the audit trail cannot be written", async () => {
  // A credential created before the trigger proves revoke rollback keeps it active.
  const existing = await createCredential({
    userId: USER_A,
    providerId: "perplexity",
    label: "Perplexity",
    secret: "sk-test-perplexity-kkkkkkkk", // gitleaks:allow
    idempotencyKey: "idem-failclosed-0001",
  });

  state.sqlite.exec(
    `CREATE TRIGGER model_engine_credential_audit_fail
     BEFORE INSERT ON audit_log
     WHEN NEW.target_type='${MODEL_ENGINE_CREDENTIAL_AUDIT_TARGET}'
     BEGIN SELECT RAISE(ABORT,'audit_unavailable'); END;`,
  );
  try {
    await assert.rejects(
      () => createCredential({
        userId: USER_A,
        providerId: "fireworks",
        label: "Fireworks",
        secret: "sk-test-fireworks-llllllll", // gitleaks:allow
        idempotencyKey: "idem-failclosed-0002",
      }),
      /audit_unavailable/,
    );
    const fireworks = state.sqlite.prepare(
      "SELECT count(*) AS total FROM model_engine_credentials WHERE user_id=? AND provider_id='fireworks'",
    ).get(USER_A) as { total: number };
    assert.equal(fireworks.total, 0, "create must roll back when the audit row fails");

    await assert.rejects(
      () => revokeCredential({ userId: USER_A, credentialId: existing.credential.id }),
      /audit_unavailable/,
    );
    const stillActive = state.sqlite.prepare(
      "SELECT status FROM model_engine_credentials WHERE id=?",
    ).get(existing.credential.id) as { status: string };
    assert.equal(stillActive.status, "active", "revoke must roll back when the audit row fails");

    await assert.rejects(
      () => recordCredentialValidation({
        userId: USER_A, credentialId: existing.credential.id, valid: true,
      }),
      /audit_unavailable/,
    );
    const unvalidated = state.sqlite.prepare(
      "SELECT last_validated_at FROM model_engine_credentials WHERE id=?",
    ).get(existing.credential.id) as { last_validated_at: number | null };
    assert.equal(unvalidated.last_validated_at, null, "validation must roll back when the audit row fails");
  } finally {
    state.sqlite.exec("DROP TRIGGER IF EXISTS model_engine_credential_audit_fail");
  }
});

const KEYRING_V1 = Buffer.alloc(32, 51).toString("base64");
const KEYRING_V2 = Buffer.alloc(32, 52).toString("base64");

test("MEDIO-1: the keyring decrypts rows written with a previous key version", async () => {
  const v1Secret = "sk-test-keyring-v1-secret"; // gitleaks:allow
  const v2Secret = "sk-test-keyring-v2-secret"; // gitleaks:allow
  let credentialId = "";

  // Phase 1: v1 is the only (active) key and no keyring exists.
  await withEnv(
    {
      MODEL_ENGINE_CREDENTIALS_KEY: KEYRING_V1,
      MODEL_ENGINE_CREDENTIALS_KEY_VERSION: "v1",
      MODEL_ENGINE_CREDENTIALS_KEYS: undefined,
    },
    async () => {
      const created = await createCredential({
        userId: USER_A,
        providerId: "keyring-a",
        label: "V1 row",
        secret: v1Secret,
        idempotencyKey: "idem-keyring-v1-0001",
      });
      credentialId = created.credential.id;
      assert.equal(created.credential.keyVersion, "v1");
      const active = await getActiveCredentialForUse({
        userId: USER_A, credentialId, providerId: "keyring-a",
      });
      assert.equal(decryptActiveCredentialSecret(active, USER_A), v1Secret);
    },
  );

  // Phase 2: rotate the active key to v2 while keeping v1 in the keyring.
  await withEnv(
    {
      MODEL_ENGINE_CREDENTIALS_KEY: KEYRING_V2,
      MODEL_ENGINE_CREDENTIALS_KEY_VERSION: "v2",
      MODEL_ENGINE_CREDENTIALS_KEYS: JSON.stringify({ v1: KEYRING_V1, v2: KEYRING_V2 }),
    },
    async () => {
      const previous = await getActiveCredentialForUse({
        userId: USER_A, credentialId, providerId: "keyring-a",
      });
      // The row still advertises its own version and decrypts with the
      // historical key, not with the active one.
      assert.equal(previous.ciphertext.keyVersion, "v1");
      assert.equal(previous.credential.keyVersion, "v1");
      assert.equal(decryptActiveCredentialSecret(previous, USER_A), v1Secret);

      // New rows are written with the active (v2) key.
      const createdV2 = await createCredential({
        userId: USER_A,
        providerId: "keyring-b",
        label: "V2 row",
        secret: v2Secret,
        idempotencyKey: "idem-keyring-v2-0001",
      });
      assert.equal(createdV2.credential.keyVersion, "v2");
      const activeV2 = await getActiveCredentialForUse({
        userId: USER_A, credentialId: createdV2.credential.id, providerId: "keyring-b",
      });
      assert.equal(decryptActiveCredentialSecret(activeV2, USER_A), v2Secret);
    },
  );

  // Phase 3: with the original key restored (v1, no keyring) the row is still
  // readable, proving the keyring path neither mutated stored rows nor global
  // state.
  await withEnv(
    {
      MODEL_ENGINE_CREDENTIALS_KEY: KEYRING_V1,
      MODEL_ENGINE_CREDENTIALS_KEY_VERSION: "v1",
      MODEL_ENGINE_CREDENTIALS_KEYS: undefined,
    },
    async () => {
      const restored = await getActiveCredentialForUse({
        userId: USER_A, credentialId, providerId: "keyring-a",
      });
      assert.equal(decryptActiveCredentialSecret(restored, USER_A), v1Secret);
    },
  );
});

test("MEDIO-1: a row whose key version is missing from the keyring fails closed", async () => {
  const secret = "sk-test-keyring-missing-secret"; // gitleaks:allow
  const created = await createCredential({
    userId: USER_A,
    providerId: "keyring-c",
    label: "Orphan row",
    secret,
    idempotencyKey: "idem-keyring-missing-0001",
  });
  const credentialId = created.credential.id;
  assert.equal(created.credential.keyVersion, "v1");

  // Active key moved to v2, but the keyring only carries v2: v1 is gone.
  await withEnv(
    {
      MODEL_ENGINE_CREDENTIALS_KEY: KEYRING_V2,
      MODEL_ENGINE_CREDENTIALS_KEY_VERSION: "v2",
      MODEL_ENGINE_CREDENTIALS_KEYS: JSON.stringify({ v2: KEYRING_V2 }),
    },
    async () => {
      const active = await getActiveCredentialForUse({
        userId: USER_A, credentialId, providerId: "keyring-c",
      });
      assert.equal(active.ciphertext.keyVersion, "v1");
      assert.throws(
        () => decryptActiveCredentialSecret(active, USER_A),
        (error: unknown) => {
          assert.equal(
            (error as Error).message,
            "model_engine_credentials_key_version_unavailable",
            "missing row versions must fail with the stable code",
          );
          // Fail closed: neither the plaintext nor key/cipher material leaks.
          const message = (error as Error).message;
          assert.equal(message.includes(secret), false);
          assert.equal(message.includes(active.ciphertext.ciphertext), false);
          assert.equal(message.includes(KEYRING_V1), false);
          assert.equal(message.includes(KEYRING_V2), false);
          return true;
        },
      );
    },
  );

  // Also fail closed when the keyring is removed entirely.
  await withEnv(
    {
      MODEL_ENGINE_CREDENTIALS_KEY: KEYRING_V2,
      MODEL_ENGINE_CREDENTIALS_KEY_VERSION: "v2",
      MODEL_ENGINE_CREDENTIALS_KEYS: undefined,
    },
    async () => {
      const active = await getActiveCredentialForUse({
        userId: USER_A, credentialId, providerId: "keyring-c",
      });
      assert.throws(
        () => decryptActiveCredentialSecret(active, USER_A),
        /model_engine_credentials_key_version_unavailable/,
      );
    },
  );

  // Restoring the original key makes the row readable again.
  assert.equal(decryptActiveCredentialSecret(
    await getActiveCredentialForUse({ userId: USER_A, credentialId, providerId: "keyring-c" }),
    USER_A,
  ), secret);
});
