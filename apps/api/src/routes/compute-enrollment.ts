import { createHash, createPublicKey, randomBytes, randomUUID, timingSafeEqual, verify } from "node:crypto";
import { Hono } from "hono";
import type { Authed } from "../middleware/auth.ts";
import { requireAuth, requirePermission } from "../middleware/auth.ts";
import { getPg, isPostgresRuntime, state } from "../lib/state.ts";
import { readJsonBodySafe } from "../lib/safe-json.ts";
import { revokeActiveCredentialsPg, revokeActiveCredentialsSqlite } from "../lib/compute-credentials.ts";
import { auditAdminAccess } from "../middleware/admin-audit.ts";

export const computeEnrollment = new Hono<Authed>();
computeEnrollment.use("*", requireAuth);

const CONSENT_POLICY_VERSION = "axyron-compute-contributor-v1";
const AUDIENCE = "axyron-compute-enrollment-v1";
const PROTOCOL = "axyron.compute.enrollment.v1";
const DOMAIN = "AXYRON-COMPUTE-DEVICE-IDENTITY-V1\n";
const CHALLENGE_TTL_MS = 5 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NONCE = /^[A-Za-z0-9_-]{43}$/;
const FINGERPRINT = /^[a-f0-9]{64}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/;

function canonicalJson(value: any): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  return "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";
}

function isCanonicalNonce(value: unknown): value is string {
  if (typeof value !== "string" || !NONCE.test(value)) return false;
  const decoded = Buffer.from(value, "base64url");
  return decoded.length === 32 && decoded.toString("base64url") === value;
}

function verifyProof(challenge: any, proof: any, now: number) {
  const challengeKeys = ["challengeId", "nonce", "issuedAt", "expiresAt", "audience"];
  if (!challenge || typeof challenge !== "object" || Array.isArray(challenge)
    || Object.keys(challenge).length !== challengeKeys.length
    || Object.keys(challenge).some((key) => !challengeKeys.includes(key))
    || !UUID.test(challenge.challengeId || "")
    || !isCanonicalNonce(challenge.nonce)
    || challenge.audience !== AUDIENCE
    || typeof challenge.issuedAt !== "string" || !Number.isFinite(Date.parse(challenge.issuedAt))
    || new Date(challenge.issuedAt).toISOString() !== challenge.issuedAt
    || typeof challenge.expiresAt !== "string" || !Number.isFinite(Date.parse(challenge.expiresAt))
    || new Date(challenge.expiresAt).toISOString() !== challenge.expiresAt) {
    return { ok: false as const, error: "enrollment_challenge_invalid" };
  }
  const issuedAt = Date.parse(challenge.issuedAt);
  const expiresAt = Date.parse(challenge.expiresAt);
  if (issuedAt > now + 30_000 || expiresAt <= now || expiresAt <= issuedAt || expiresAt - issuedAt > CHALLENGE_TTL_MS) {
    return { ok: false as const, error: "enrollment_challenge_expired" };
  }

  const proofKeys = ["protocol", "challengeId", "publicKeyPem", "deviceFingerprintSha256", "signatureBase64Url", "consentAccepted", "consentPolicyVersion"];
  if (!proof || typeof proof !== "object" || Array.isArray(proof)
    || Object.keys(proof).length !== proofKeys.length
    || Object.keys(proof).some((key) => !proofKeys.includes(key))
    || proof.protocol !== PROTOCOL || proof.challengeId !== challenge.challengeId
    || typeof proof.publicKeyPem !== "string" || proof.publicKeyPem.length < 1 || proof.publicKeyPem.length > 2048
    || typeof proof.deviceFingerprintSha256 !== "string" || !FINGERPRINT.test(proof.deviceFingerprintSha256)
    || typeof proof.signatureBase64Url !== "string" || !SIGNATURE.test(proof.signatureBase64Url)
    || proof.consentAccepted !== true || proof.consentPolicyVersion !== CONSENT_POLICY_VERSION) {
    return { ok: false as const, error: "enrollment_proof_invalid" };
  }

  try {
    const publicKey = createPublicKey(proof.publicKeyPem);
    if (publicKey.asymmetricKeyType !== "ed25519") return { ok: false as const, error: "enrollment_public_key_invalid" };
    const fingerprint = createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest();
    const claimed = Buffer.from(proof.deviceFingerprintSha256, "hex");
    if (claimed.length !== fingerprint.length || !timingSafeEqual(fingerprint, claimed)) {
      return { ok: false as const, error: "enrollment_fingerprint_mismatch" };
    }
    const payload = {
      protocol: PROTOCOL,
      challengeId: challenge.challengeId,
      nonce: challenge.nonce,
      issuedAt: challenge.issuedAt,
      expiresAt: challenge.expiresAt,
      audience: challenge.audience,
      deviceFingerprintSha256: proof.deviceFingerprintSha256,
      consentAccepted: proof.consentAccepted,
      consentPolicyVersion: proof.consentPolicyVersion,
    };
    const signature = Buffer.from(proof.signatureBase64Url, "base64url");
    if (signature.length !== 64 || signature.toString("base64url") !== proof.signatureBase64Url
      || !verify(null, Buffer.from(DOMAIN + canonicalJson(payload), "utf8"), publicKey, signature)) {
      return { ok: false as const, error: "enrollment_signature_invalid" };
    }
    return { ok: true as const, fingerprint: proof.deviceFingerprintSha256, publicKeyPem: proof.publicKeyPem, consentPolicyVersion: proof.consentPolicyVersion };
  } catch {
    return { ok: false as const, error: "enrollment_proof_invalid" };
  }
}

computeEnrollment.post("/challenges", async (c) => {
  const user = c.get("user");
  const now = Date.now();
  const id = randomUUID();
  const nonce = randomBytes(32).toString("base64url");
  const issuedAt = new Date(now).toISOString();
  const expiresAt = new Date(now + CHALLENGE_TTL_MS).toISOString();
  try {
    if (isPostgresRuntime()) {
      await getPg().query(
        "INSERT INTO compute_enrollment_challenges(id,owner_user_id,nonce,issued_at_ms,expires_at_ms,created_at_ms) VALUES($1,$2,$3,$4,$5,$4)",
        [id,user.id,nonce,now,now + CHALLENGE_TTL_MS],
      );
    } else {
      state.sqlite.prepare(
        "INSERT INTO compute_enrollment_challenges(id,owner_user_id,nonce,issued_at_ms,expires_at_ms,created_at_ms) VALUES(?,?,?,?,?,?)",
      ).run(id,user.id,nonce,now,now + CHALLENGE_TTL_MS,now);
    }
    return c.json({ ok: true, challenge: { challengeId: id, nonce, issuedAt, expiresAt, audience: AUDIENCE }, consentPolicyVersion: CONSENT_POLICY_VERSION }, 201);
  } catch {
    return c.json({ ok: false, error: "compute_enrollment_unavailable" }, 503);
  }
});

computeEnrollment.post("/enroll", async (c) => {
  const user = c.get("user");
  const bodyResult = await readJsonBodySafe(c);
  if (!bodyResult.ok) return c.json({ ok: false, error: bodyResult.error }, 400);
  const body = bodyResult.data as any;
  if (!body || body.consentAccepted !== true || body.consentPolicyVersion !== CONSENT_POLICY_VERSION
    || typeof body.challengeId !== "string" || !UUID.test(body.challengeId)
    || !body.proof || typeof body.proof !== "object" || Array.isArray(body.proof)) {
    return c.json({ ok: false, error: "explicit_contributor_consent_required" }, 400);
  }
  const now = Date.now();
  const nodeId = randomUUID();
  const eventId = randomUUID();

  if (isPostgresRuntime()) {
    const client = await getPg().connect();
    try {
      await client.query("BEGIN");
      const selected = await client.query(
        "SELECT id,nonce,issued_at_ms,expires_at_ms,consumed_at_ms FROM compute_enrollment_challenges WHERE id=$1 AND owner_user_id=$2 FOR UPDATE",
        [body.challengeId,user.id],
      );
      const row = selected.rows[0];
      if (!row || row.consumed_at_ms !== null || Number(row.expires_at_ms) <= now) {
        await client.query("ROLLBACK");
        return c.json({ ok: false, error: "enrollment_challenge_unavailable" }, 409);
      }
      const challenge = {
        challengeId: row.id,
        nonce: row.nonce,
        issuedAt: new Date(Number(row.issued_at_ms)).toISOString(),
        expiresAt: new Date(Number(row.expires_at_ms)).toISOString(),
        audience: AUDIENCE,
      };
      const checked = verifyProof(challenge, body.proof, now);
      if (!checked.ok) {
        await client.query("ROLLBACK");
        return c.json({ ok: false, error: checked.error }, 400);
      }
      const consumed = await client.query(
        "UPDATE compute_enrollment_challenges SET consumed_at_ms=$1 WHERE id=$2 AND owner_user_id=$3 AND consumed_at_ms IS NULL AND expires_at_ms>$1 RETURNING id",
        [now,body.challengeId,user.id],
      );
      if (consumed.rowCount !== 1) {
        await client.query("ROLLBACK");
        return c.json({ ok: false, error: "enrollment_challenge_replayed" }, 409);
      }
      await client.query(
        "INSERT INTO compute_nodes(id,owner_user_id,device_fingerprint_sha256,public_key_pem,status,consent_policy_version,consented_at_ms,created_at_ms,updated_at_ms) VALUES($1,$2,$3,$4,'pending',$5,$6,$6,$6)",
        [nodeId,user.id,checked.fingerprint,checked.publicKeyPem,CONSENT_POLICY_VERSION,now],
      );
      await client.query(
        "INSERT INTO compute_node_events(id,node_id,actor_user_id,event_type,metadata_json,created_at_ms) VALUES($1,$2,$3,'enrolled',$4::jsonb,$5)",
        [eventId,nodeId,user.id,JSON.stringify({ consentPolicyVersion: CONSENT_POLICY_VERSION, proofProtocol: PROTOCOL }),now],
      );
      await client.query("COMMIT");
      return c.json({ ok: true, node: { id: nodeId, fingerprintSha256: checked.fingerprint, status: "pending", consentPolicyVersion: CONSENT_POLICY_VERSION } }, 201);
    } catch (error: any) {
      await client.query("ROLLBACK").catch(() => {});
      if (error?.code === "23505") return c.json({ ok: false, error: "compute_device_already_enrolled" }, 409);
      return c.json({ ok: false, error: "compute_enrollment_unavailable" }, 503);
    } finally {
      client.release();
    }
  }

  try {
    const result = state.sqlite.transaction(() => {
      const row = state.sqlite.prepare(
        "SELECT id,nonce,issued_at_ms,expires_at_ms,consumed_at_ms FROM compute_enrollment_challenges WHERE id=? AND owner_user_id=?",
      ).get(body.challengeId,user.id) as any;
      if (!row || row.consumed_at_ms !== null || Number(row.expires_at_ms) <= now) {
        throw Object.assign(new Error("enrollment_challenge_unavailable"), { code: "challenge_unavailable" });
      }
      const challenge = {
        challengeId: row.id,
        nonce: row.nonce,
        issuedAt: new Date(Number(row.issued_at_ms)).toISOString(),
        expiresAt: new Date(Number(row.expires_at_ms)).toISOString(),
        audience: AUDIENCE,
      };
      const checked = verifyProof(challenge, body.proof, now);
      if (!checked.ok) throw Object.assign(new Error(checked.error), { code: checked.error });
      const consumed = state.sqlite.prepare(
        "UPDATE compute_enrollment_challenges SET consumed_at_ms=? WHERE id=? AND owner_user_id=? AND consumed_at_ms IS NULL AND expires_at_ms>?",
      ).run(now,body.challengeId,user.id,now);
      if (consumed.changes !== 1) throw Object.assign(new Error("enrollment_challenge_replayed"), { code: "challenge_replayed" });
      state.sqlite.prepare(
        "INSERT INTO compute_nodes(id,owner_user_id,device_fingerprint_sha256,public_key_pem,status,consent_policy_version,consented_at_ms,created_at_ms,updated_at_ms) VALUES(?,?,?,?, 'pending',?,?,?,?)",
      ).run(nodeId,user.id,checked.fingerprint,checked.publicKeyPem,CONSENT_POLICY_VERSION,now,now,now);
      state.sqlite.prepare(
        "INSERT INTO compute_node_events(id,node_id,actor_user_id,event_type,metadata_json,created_at_ms) VALUES(?,?,?,'enrolled',?,?)",
      ).run(eventId,nodeId,user.id,JSON.stringify({ consentPolicyVersion: CONSENT_POLICY_VERSION, proofProtocol: PROTOCOL }),now);
      return checked;
    }).immediate();
    return c.json({ ok: true, node: { id: nodeId, fingerprintSha256: result.fingerprint, status: "pending", consentPolicyVersion: CONSENT_POLICY_VERSION } }, 201);
  } catch (error: any) {
    if (error?.code === "challenge_unavailable") return c.json({ ok: false, error: "enrollment_challenge_unavailable" }, 409);
    if (error?.code === "challenge_replayed") return c.json({ ok: false, error: "enrollment_challenge_replayed" }, 409);
    if (typeof error?.code === "string" && error.code.startsWith("enrollment_")) return c.json({ ok: false, error: error.code }, 400);
    if (/UNIQUE constraint failed/.test(String(error?.message))) return c.json({ ok: false, error: "compute_device_already_enrolled" }, 409);
    return c.json({ ok: false, error: "compute_enrollment_unavailable" }, 503);
  }
});

computeEnrollment.get("/nodes", async (c) => {
  const user = c.get("user");
  try {
    const rows = isPostgresRuntime()
      ? (await getPg().query(
          "SELECT id,device_fingerprint_sha256 AS \"fingerprintSha256\",status,consent_policy_version AS \"consentPolicyVersion\",consented_at_ms AS \"consentedAtMs\",last_heartbeat_at_ms AS \"lastHeartbeatAtMs\",created_at_ms AS \"createdAtMs\",updated_at_ms AS \"updatedAtMs\" FROM compute_nodes WHERE owner_user_id=$1 ORDER BY created_at_ms DESC LIMIT 100",
          [user.id],
        )).rows
      : state.sqlite.prepare(
          "SELECT id,device_fingerprint_sha256 AS fingerprintSha256,status,consent_policy_version AS consentPolicyVersion,consented_at_ms AS consentedAtMs,last_heartbeat_at_ms AS lastHeartbeatAtMs,created_at_ms AS createdAtMs,updated_at_ms AS updatedAtMs FROM compute_nodes WHERE owner_user_id=? ORDER BY created_at_ms DESC LIMIT 100",
        ).all(user.id);
    return c.json({ ok: true, nodes: rows });
  } catch {
    return c.json({ ok: false, error: "compute_nodes_unavailable" }, 503);
  }
});

computeEnrollment.post("/nodes/:id/revoke", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  if (!UUID.test(id)) return c.json({ ok: false, error: "invalid_node_id" }, 400);
  const bodyResult = await readJsonBodySafe(c);
  if (!bodyResult.ok) return c.json({ ok: false, error: bodyResult.error }, 400);
  const revokeBody = bodyResult.data as { reason?: unknown } | null;
  const reason = typeof revokeBody?.reason === "string" ? revokeBody.reason.trim().slice(0, 500) : "owner_revoked";
  const now = Date.now();
  if (isPostgresRuntime()) {
    const client = await getPg().connect();
    try {
      await client.query("BEGIN");
      const updated = await client.query(
        "UPDATE compute_nodes SET status='revoked',revoked_at_ms=$1,revoke_reason=$2,updated_at_ms=$1 WHERE id=$3 AND owner_user_id=$4 AND status<>'revoked' RETURNING id",
        [now,reason,id,user.id],
      );
      if (updated.rowCount !== 1) { await client.query("ROLLBACK"); return c.json({ ok: false, error: "compute_node_not_found_or_revoked" }, 404); }
      await revokeActiveCredentialsPg(client, { nodeId: id, actorUserId: user.id, reason, now });
      await client.query(
        "INSERT INTO compute_node_events(id,node_id,actor_user_id,event_type,reason,created_at_ms) VALUES($1,$2,$3,'revoked',$4,$5)",
        [randomUUID(),id,user.id,reason,now],
      );
      await client.query("COMMIT");
      return c.json({ ok: true, nodeId: id, status: "revoked" });
    } catch {
      await client.query("ROLLBACK").catch(() => {});
      return c.json({ ok: false, error: "compute_node_revoke_unavailable" }, 503);
    } finally { client.release(); }
  }
  try {
    state.sqlite.transaction(() => {
      const updated = state.sqlite.prepare(
        "UPDATE compute_nodes SET status='revoked',revoked_at_ms=?,revoke_reason=?,updated_at_ms=? WHERE id=? AND owner_user_id=? AND status<>'revoked'",
      ).run(now,reason,now,id,user.id);
      if (updated.changes !== 1) throw new Error("compute_node_not_found_or_revoked");
      revokeActiveCredentialsSqlite({ nodeId: id, actorUserId: user.id, reason, now });
      state.sqlite.prepare(
        "INSERT INTO compute_node_events(id,node_id,actor_user_id,event_type,reason,created_at_ms) VALUES(?,?,?,'revoked',?,?)",
      ).run(randomUUID(),id,user.id,reason,now);
    }).immediate();
    return c.json({ ok: true, nodeId: id, status: "revoked" });
  } catch (error: any) {
    if (error?.message === "compute_node_not_found_or_revoked") return c.json({ ok: false, error: error.message }, 404);
    return c.json({ ok: false, error: "compute_node_revoke_unavailable" }, 503);
  }
});

computeEnrollment.post("/admin/nodes/:id/status", requirePermission("admin:write"), auditAdminAccess, async (c) => {
  const id = c.req.param("id");
  if (!UUID.test(id)) return c.json({ ok: false, error: "invalid_node_id" }, 400);
  const bodyResult = await readJsonBodySafe(c);
  if (!bodyResult.ok) return c.json({ ok: false, error: bodyResult.error }, 400);
  const body = bodyResult.data as { status?: unknown; reason?: unknown } | null;
  const target = body?.status;
  if (target !== "approved" && target !== "suspended" && target !== "revoked") {
    return c.json({ ok: false, error: "invalid_compute_node_status" }, 400);
  }
  const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
  if (reason.length < 3 || reason.length > 500) return c.json({ ok: false, error: "compute_node_reason_required" }, 400);
  const actor = c.get("user");
  const now = Date.now();
  const eventType = target;
  const allowedFrom = target === "approved" ? ["pending", "suspended"] : target === "suspended" ? ["approved"] : ["pending", "approved", "suspended"];
  if (isPostgresRuntime()) {
    const client = await getPg().connect();
    try {
      await client.query("BEGIN");
      const selected = await client.query("SELECT id,status FROM compute_nodes WHERE id=$1 FOR UPDATE", [id]);
      const existing = selected.rows[0];
      if (!existing) { await client.query("ROLLBACK"); return c.json({ ok: false, error: "compute_node_not_found" }, 404); }
      if (!allowedFrom.includes(existing.status)) { await client.query("ROLLBACK"); return c.json({ ok: false, error: "compute_node_transition_denied", currentStatus: existing.status }, 409); }
      const updated = await client.query(
        "UPDATE compute_nodes SET status=$1,revoked_at_ms=$2,revoke_reason=$3,updated_at_ms=$4 WHERE id=$5 RETURNING id,status",
        [target,target === "revoked" ? now : null,target === "revoked" ? reason : null,now,id],
      );
      if (target !== "approved") {
        await revokeActiveCredentialsPg(client, { nodeId: id, actorUserId: actor.id, reason, now });
      }
      await client.query(
        "INSERT INTO compute_node_events(id,node_id,actor_user_id,event_type,reason,metadata_json,created_at_ms) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)",
        [randomUUID(),id,actor.id,eventType,reason,JSON.stringify({ previousStatus: existing.status, source: "admin" }),now],
      );
      await client.query("COMMIT");
      return c.json({ ok: true, nodeId: id, status: updated.rows[0].status });
    } catch {
      await client.query("ROLLBACK").catch(() => {});
      return c.json({ ok: false, error: "compute_node_admin_transition_unavailable" }, 503);
    } finally { client.release(); }
  }
  try {
    const result = state.sqlite.transaction(() => {
      const existing = state.sqlite.prepare("SELECT id,status FROM compute_nodes WHERE id=?").get(id) as { id: string; status: string } | undefined;
      if (!existing) throw Object.assign(new Error("compute_node_not_found"), { code: "not_found" });
      if (!allowedFrom.includes(existing.status)) throw Object.assign(new Error("compute_node_transition_denied"), { code: "transition_denied", currentStatus: existing.status });
      const updated = state.sqlite.prepare(
        "UPDATE compute_nodes SET status=?,revoked_at_ms=?,revoke_reason=?,updated_at_ms=? WHERE id=? AND status=?",
      ).run(target,target === "revoked" ? now : null,target === "revoked" ? reason : null,now,id,existing.status);
      if (updated.changes !== 1) throw Object.assign(new Error("compute_node_transition_conflict"), { code: "transition_conflict" });
      if (target !== "approved") {
        revokeActiveCredentialsSqlite({ nodeId: id, actorUserId: actor.id, reason, now });
      }
      state.sqlite.prepare(
        "INSERT INTO compute_node_events(id,node_id,actor_user_id,event_type,reason,metadata_json,created_at_ms) VALUES(?,?,?,?,?,?,?)",
      ).run(randomUUID(),id,actor.id,eventType,reason,JSON.stringify({ previousStatus: existing.status, source: "admin" }),now);
      return { id, status: target };
    }).immediate();
    return c.json({ ok: true, nodeId: result.id, status: result.status });
  } catch (error: any) {
    if (error?.code === "not_found") return c.json({ ok: false, error: "compute_node_not_found" }, 404);
    if (error?.code === "transition_denied") return c.json({ ok: false, error: "compute_node_transition_denied", currentStatus: error.currentStatus }, 409);
    if (error?.code === "transition_conflict") return c.json({ ok: false, error: "compute_node_transition_conflict" }, 409);
    return c.json({ ok: false, error: "compute_node_admin_transition_unavailable" }, 503);
  }
});
