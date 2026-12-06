import { createHash, randomBytes, randomUUID } from "node:crypto";
import { getPg, isPostgresRuntime, state } from "./state.ts";
import { computeCredentialTtlMs } from "./compute-flags.ts";

export const COMPUTE_WORKER_TOKEN_PATTERN = /^axc_[A-Za-z0-9_-]{43}$/;
const TOKEN_PREFIX_LENGTH = 12;

export interface IssuedComputeCredential {
  id: string;
  token: string;
  tokenPrefix: string;
  expiresAtMs: number;
}

export type IssueCredentialResult =
  | { ok: true; credential: IssuedComputeCredential; rotated: boolean }
  | { ok: false; error: "not_found" | "not_approved" | "unavailable" };

export type RevokeCredentialResult =
  | { ok: true; revoked: number }
  | { ok: false; error: "not_found" | "unavailable" };

export function hashComputeWorkerToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function generateToken(): { token: string; hash: string; prefix: string } {
  const token = `axc_${randomBytes(32).toString("base64url")}`;
  return {
    token,
    hash: hashComputeWorkerToken(token),
    prefix: token.slice(0, TOKEN_PREFIX_LENGTH),
  };
}

function sanitizeReason(value: unknown, fallback: string): string {
  const reason = typeof value === "string" ? value.trim() : "";
  return (reason || fallback).slice(0, 500);
}

interface RevokeInput {
  nodeId: string;
  actorUserId: string | null;
  reason: string;
  now: number;
}

/**
 * Revoke every active credential for a node. The caller owns the transaction.
 */
export async function revokeActiveCredentialsPg(client: import("pg").PoolClient, input: RevokeInput): Promise<number> {
  const active = await client.query(
    "SELECT id FROM compute_node_credentials WHERE node_id=$1 AND status='active'",
    [input.nodeId],
  );
  if (active.rowCount === 0) return 0;
  await client.query(
    "UPDATE compute_node_credentials SET status='revoked',revoked_at_ms=$1,revoke_reason=$2 WHERE node_id=$3 AND status='active'",
    [input.now, input.reason, input.nodeId],
  );
  for (const row of active.rows) {
    await client.query(
      "INSERT INTO compute_node_credential_events(id,node_id,credential_id,actor_user_id,event_type,reason,metadata_json,created_at_ms) VALUES($1,$2,$3,$4,'revoked',$5,$6::jsonb,$7)",
      [randomUUID(), input.nodeId, row.id, input.actorUserId, input.reason, JSON.stringify({ source: "server" }), input.now],
    );
  }
  return active.rowCount ?? 0;
}

/**
 * Revoke every active credential for a node inside the caller's SQLite
 * transaction.
 */
export function revokeActiveCredentialsSqlite(input: RevokeInput): number {
  const active = state.sqlite.prepare(
    "SELECT id FROM compute_node_credentials WHERE node_id=? AND status='active'",
  ).all(input.nodeId) as Array<{ id: string }>;
  if (active.length === 0) return 0;
  state.sqlite.prepare(
    "UPDATE compute_node_credentials SET status='revoked',revoked_at_ms=?,revoke_reason=? WHERE node_id=? AND status='active'",
  ).run(input.now, input.reason, input.nodeId);
  const insert = state.sqlite.prepare(
    "INSERT INTO compute_node_credential_events(id,node_id,credential_id,actor_user_id,event_type,reason,metadata_json,created_at_ms) VALUES(?,?,?,?,?,'revoked',?,?)",
  );
  for (const row of active) {
    insert.run(randomUUID(), input.nodeId, row.id, input.actorUserId, "revoked", JSON.stringify({ source: "server" }), input.now);
  }
  return active.length;
}

async function issuePg(input: {
  nodeId: string;
  ownerUserId: string;
  actorUserId: string;
  reason: string;
  token: { token: string; hash: string; prefix: string };
  expiresAtMs: number;
}): Promise<IssueCredentialResult> {
  const client = await getPg().connect();
  const now = Date.now();
  try {
    await client.query("BEGIN");
    const selected = await client.query(
      "SELECT id,status FROM compute_nodes WHERE id=$1 AND owner_user_id=$2 FOR UPDATE",
      [input.nodeId, input.ownerUserId],
    );
    const node = selected.rows[0];
    if (!node) {
      await client.query("ROLLBACK");
      return { ok: false, error: "not_found" };
    }
    if (node.status !== "approved") {
      await client.query("ROLLBACK");
      return { ok: false, error: "not_approved" };
    }
    const revoked = await revokeActiveCredentialsPg(client, {
      nodeId: input.nodeId,
      actorUserId: input.actorUserId,
      reason: "credential_rotated",
      now,
    });
    const credentialId = randomUUID();
    await client.query(
      "INSERT INTO compute_node_credentials(id,node_id,token_hash,token_prefix,status,expires_at_ms,created_at_ms) VALUES($1,$2,$3,$4,'active',$5,$6)",
      [credentialId, input.nodeId, input.token.hash, input.token.prefix, input.expiresAtMs, now],
    );
    await client.query(
      "INSERT INTO compute_node_credential_events(id,node_id,credential_id,actor_user_id,event_type,reason,metadata_json,created_at_ms) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8)",
      [
        randomUUID(),
        input.nodeId,
        credentialId,
        input.actorUserId,
        revoked > 0 ? "rotated" : "issued",
        input.reason,
        JSON.stringify({ tokenPrefix: input.token.prefix, expiresAtMs: input.expiresAtMs }),
        now,
      ],
    );
    await client.query("COMMIT");
    return {
      ok: true,
      credential: { id: credentialId, token: input.token.token, tokenPrefix: input.token.prefix, expiresAtMs: input.expiresAtMs },
      rotated: revoked > 0,
    };
  } catch {
    await client.query("ROLLBACK").catch(() => {});
    return { ok: false, error: "unavailable" };
  } finally {
    client.release();
  }
}

function issueSqlite(input: {
  nodeId: string;
  ownerUserId: string;
  actorUserId: string;
  reason: string;
  token: { token: string; hash: string; prefix: string };
  expiresAtMs: number;
}): IssueCredentialResult {
  const now = Date.now();
  try {
    return state.sqlite.transaction(() => {
      const node = state.sqlite.prepare(
        "SELECT id,status FROM compute_nodes WHERE id=? AND owner_user_id=?",
      ).get(input.nodeId, input.ownerUserId) as { id: string; status: string } | undefined;
      if (!node) throw Object.assign(new Error("not_found"), { code: "not_found" });
      if (node.status !== "approved") throw Object.assign(new Error("not_approved"), { code: "not_approved" });
      const revoked = revokeActiveCredentialsSqlite({
        nodeId: input.nodeId,
        actorUserId: input.actorUserId,
        reason: "credential_rotated",
        now,
      });
      const credentialId = randomUUID();
      state.sqlite.prepare(
        "INSERT INTO compute_node_credentials(id,node_id,token_hash,token_prefix,status,expires_at_ms,created_at_ms) VALUES(?,?,?,?, 'active',?,?)",
      ).run(credentialId, input.nodeId, input.token.hash, input.token.prefix, input.expiresAtMs, now);
      state.sqlite.prepare(
        "INSERT INTO compute_node_credential_events(id,node_id,credential_id,actor_user_id,event_type,reason,metadata_json,created_at_ms) VALUES(?,?,?,?,?,?,?,?)",
      ).run(
        randomUUID(),
        input.nodeId,
        credentialId,
        input.actorUserId,
        revoked > 0 ? "rotated" : "issued",
        input.reason,
        JSON.stringify({ tokenPrefix: input.token.prefix, expiresAtMs: input.expiresAtMs }),
        now,
      );
      return {
        ok: true as const,
        credential: { id: credentialId, token: input.token.token, tokenPrefix: input.token.prefix, expiresAtMs: input.expiresAtMs },
        rotated: revoked > 0,
      };
    }).immediate();
  } catch (error: any) {
    if (error?.code === "not_found") return { ok: false, error: "not_found" };
    if (error?.code === "not_approved") return { ok: false, error: "not_approved" };
    return { ok: false, error: "unavailable" };
  }
}

/**
 * Issue a new worker credential for an approved node. The previous active
 * credential is revoked in the same transaction, so at most one token is valid.
 */
export async function issueComputeNodeCredential(input: {
  nodeId: string;
  ownerUserId: string;
  actorUserId: string;
  reason?: unknown;
}): Promise<IssueCredentialResult> {
  const token = generateToken();
  const expiresAtMs = Date.now() + computeCredentialTtlMs();
  const common = {
    nodeId: input.nodeId,
    ownerUserId: input.ownerUserId,
    actorUserId: input.actorUserId,
    reason: sanitizeReason(input.reason, "owner_requested"),
    token,
    expiresAtMs,
  };
  try {
    return isPostgresRuntime() ? await issuePg(common) : issueSqlite(common);
  } catch {
    return { ok: false, error: "unavailable" };
  }
}

/**
 * Owner-scoped revocation. Only the owner can revoke their node credentials
 * through this path; administrative transitions use the transaction-scoped
 * helpers above.
 */
export async function revokeComputeNodeCredentials(input: {
  nodeId: string;
  ownerUserId: string;
  actorUserId: string;
  reason?: unknown;
}): Promise<RevokeCredentialResult> {
  const now = Date.now();
  const reason = sanitizeReason(input.reason, "owner_revoked");
  if (isPostgresRuntime()) {
    let client: import("pg").PoolClient | null = null;
    try {
      client = await getPg().connect();
      await client.query("BEGIN");
      const selected = await client.query(
        "SELECT id FROM compute_nodes WHERE id=$1 AND owner_user_id=$2 FOR UPDATE",
        [input.nodeId, input.ownerUserId],
      );
      if (selected.rowCount !== 1) {
        await client.query("ROLLBACK");
        return { ok: false, error: "not_found" };
      }
      const revoked = await revokeActiveCredentialsPg(client, {
        nodeId: input.nodeId,
        actorUserId: input.actorUserId,
        reason,
        now,
      });
      await client.query("COMMIT");
      return { ok: true, revoked };
    } catch {
      await client?.query("ROLLBACK").catch(() => {});
      return { ok: false, error: "unavailable" };
    } finally {
      client?.release();
    }
  }
  try {
    const revoked = state.sqlite.transaction(() => {
      const node = state.sqlite.prepare(
        "SELECT id FROM compute_nodes WHERE id=? AND owner_user_id=?",
      ).get(input.nodeId, input.ownerUserId);
      if (!node) throw Object.assign(new Error("not_found"), { code: "not_found" });
      return revokeActiveCredentialsSqlite({
        nodeId: input.nodeId,
        actorUserId: input.actorUserId,
        reason,
        now,
      });
    }).immediate();
    return { ok: true, revoked };
  } catch (error: any) {
    if (error?.code === "not_found") return { ok: false, error: "not_found" };
    return { ok: false, error: "unavailable" };
  }
}
