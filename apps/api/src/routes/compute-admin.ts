import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { requireAuth, requireAdmin, requirePermission, type Authed } from "../middleware/auth.ts";
import { auditAdminAccess } from "../middleware/admin-audit.ts";
import { getPg, isPostgresRuntime, state } from "../lib/state.ts";
import { readJsonBodySafe } from "../lib/safe-json.ts";
import {
  computeArtifactsEnabled,
  computeCreditsEnabled,
  computeFreeQuotaEnabled,
  computeHeartbeatOnlineWindowMs,
  computeJobsEnabled,
} from "../lib/compute-flags.ts";
import { computeFreeQuotaPolicy } from "../lib/compute-free-quotas.ts";
import { COMPUTE_CREDIT_MAX_REWARD, getComputeCreditsSummary } from "../lib/compute-credits.ts";
import {
  COMPUTE_JOB_STATUSES,
  cancelComputeJob,
  createComputeJob,
  getComputeJob,
  listComputeJobEvents,
  listComputeJobs,
} from "../lib/compute-jobs.ts";
import {
  COMPUTE_MODEL_STATUSES,
  COMPUTE_MODEL_RUNTIMES,
  COMPUTE_MODEL_CAPABILITIES,
  mapComputeModelRow,
  parseJson,
} from "../lib/compute-models.ts";
import {
  COMPUTE_ARTIFACT_STATUSES,
  createComputeArtifact,
  listComputeArtifacts,
  revokeComputeArtifact,
  verifyComputeArtifact,
} from "../lib/compute-artifacts.ts";

export const computeAdmin = new Hono<Authed>();
computeAdmin.use("*", requireAuth, requireAdmin, auditAdminAccess);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MODEL_ID = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const MODEL_VERSION = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const SHA256 = /^[a-f0-9]{64}$/;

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

function has(body: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, key);
}

function text(value: unknown, min: number, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length >= min && trimmed.length <= max ? trimmed : null;
}

function optionalText(value: unknown, max: number): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length <= max ? trimmed : undefined;
}

function integer(value: unknown, min: number, max: number): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : null;
}

function optionalInteger(value: unknown, min: number, max: number): number | null | undefined {
  if (value === null) return null;
  const parsed = integer(value, min, max);
  return parsed === null ? undefined : parsed;
}

function parseCapabilities(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > 8) return null;
  const result: string[] = [];
  for (const candidate of value) {
    if (typeof candidate !== "string" || !COMPUTE_MODEL_CAPABILITIES.has(candidate) || result.includes(candidate)) return null;
    result.push(candidate);
  }
  return result;
}

interface ModelFields {
  name: string;
  version: string;
  license: string;
  licenseUrl: string | null;
  licenseVerified: boolean;
  licenseEvidence: string | null;
  artifactSha256: string | null;
  sizeBytes: number | null;
  contextLength: number | null;
  minVramMb: number | null;
  runtime: string | null;
  capabilities: string[];
  status: string;
  approvedByUserId: string | null;
  approvedAtMs: number | null;
  disabledReason: string | null;
}

function fieldsFromRow(row: any): ModelFields {
  const mapped = mapComputeModelRow(row);
  return {
    name: mapped.name,
    version: mapped.version,
    license: mapped.license,
    licenseUrl: mapped.licenseUrl,
    licenseVerified: mapped.licenseVerified,
    licenseEvidence: row.license_evidence ?? null,
    artifactSha256: mapped.artifactSha256,
    sizeBytes: mapped.sizeBytes,
    contextLength: mapped.contextLength,
    minVramMb: mapped.minVramMb,
    runtime: mapped.runtime,
    capabilities: mapped.capabilities,
    status: mapped.status,
    approvedByUserId: mapped.approvedByUserId,
    approvedAtMs: mapped.approvedAtMs,
    disabledReason: mapped.disabledReason,
  };
}

function validateModel(fields: ModelFields): string | null {
  if (!MODEL_VERSION.test(fields.version)) return "invalid_model_version";
  if (!fields.name || fields.name.length > 120) return "invalid_model_name";
  if (!fields.license || fields.license.length > 64) return "invalid_model_license";
  if (fields.licenseUrl && (!fields.licenseUrl.startsWith("https://") || fields.licenseUrl.length > 500)) return "invalid_model_license_url";
  if (fields.licenseVerified && (!fields.licenseEvidence || fields.licenseEvidence.trim().length < 3)) {
    return "compute_model_license_evidence_required";
  }
  if (fields.artifactSha256 && !SHA256.test(fields.artifactSha256)) return "invalid_model_artifact_sha256";
  if (fields.status === "approved") {
    if (!fields.licenseVerified) return "compute_model_license_verification_required";
    if (!fields.artifactSha256) return "compute_model_artifact_sha256_required";
    if (!fields.sizeBytes || !fields.contextLength || !fields.minVramMb) return "compute_model_requirements_required";
    if (!fields.runtime || !COMPUTE_MODEL_RUNTIMES.has(fields.runtime)) return "compute_model_runtime_required";
    if (!fields.approvedByUserId || !fields.approvedAtMs) return "compute_model_approver_required";
  }
  if (fields.status === "disabled" && (!fields.disabledReason || fields.disabledReason.trim().length < 3)) {
    return "compute_model_disable_reason_required";
  }
  return null;
}

function modelParams(fields: ModelFields, now: number): unknown[] {
  return [
    fields.name,
    fields.version,
    fields.license,
    fields.licenseUrl,
    fields.licenseVerified ? 1 : 0,
    fields.licenseEvidence,
    fields.artifactSha256,
    fields.sizeBytes,
    fields.contextLength,
    fields.minVramMb,
    fields.runtime,
    JSON.stringify(fields.capabilities),
    fields.status,
    fields.approvedByUserId,
    fields.approvedAtMs,
    fields.disabledReason,
    now,
  ];
}

interface ModelEventInput {
  modelId: string;
  actorUserId: string;
  eventType: "registered" | "updated" | "approved" | "disabled";
  reason: string | null;
  metadata: Record<string, unknown>;
  now: number;
}

async function insertModelEventPg(client: import("pg").PoolClient, input: ModelEventInput): Promise<void> {
  await client.query(
    "INSERT INTO compute_model_events(id,model_id,actor_user_id,event_type,reason,metadata_json,created_at_ms) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)",
    [randomUUID(), input.modelId, input.actorUserId, input.eventType, input.reason, JSON.stringify(input.metadata), input.now],
  );
}

function insertModelEventSqlite(input: ModelEventInput): void {
  state.sqlite.prepare(
    "INSERT INTO compute_model_events(id,model_id,actor_user_id,event_type,reason,metadata_json,created_at_ms) VALUES(?,?,?,?,?,?,?)",
  ).run(randomUUID(), input.modelId, input.actorUserId, input.eventType, input.reason, JSON.stringify(input.metadata), input.now);
}

async function loadModel(id: string): Promise<any | null> {
  return isPostgresRuntime()
    ? (await getPg().query("SELECT * FROM compute_models WHERE id=$1 LIMIT 1", [id])).rows[0] ?? null
    : state.sqlite.prepare("SELECT * FROM compute_models WHERE id=? LIMIT 1").get(id) ?? null;
}

computeAdmin.get("/summary", async (c) => {
  const now = Date.now();
  const onlineSince = now - computeHeartbeatOnlineWindowMs();
  try {
    const nodeRows = isPostgresRuntime()
      ? (await getPg().query("SELECT status, COUNT(*) AS count FROM compute_nodes GROUP BY status")).rows
      : state.sqlite.prepare("SELECT status, COUNT(*) AS count FROM compute_nodes GROUP BY status").all();
    const modelRows = isPostgresRuntime()
      ? (await getPg().query("SELECT status, COUNT(*) AS count FROM compute_models GROUP BY status")).rows
      : state.sqlite.prepare("SELECT status, COUNT(*) AS count FROM compute_models GROUP BY status").all();
    const jobRows = isPostgresRuntime()
      ? (await getPg().query("SELECT status, COUNT(*) AS count FROM compute_jobs GROUP BY status")).rows
      : state.sqlite.prepare("SELECT status, COUNT(*) AS count FROM compute_jobs GROUP BY status").all();
    const artifactRows = isPostgresRuntime()
      ? (await getPg().query("SELECT status, COUNT(*) AS count FROM compute_artifacts GROUP BY status")).rows
      : state.sqlite.prepare("SELECT status, COUNT(*) AS count FROM compute_artifacts GROUP BY status").all();
    const quotaReservationRows = isPostgresRuntime()
      ? (await getPg().query("SELECT status, COUNT(*) AS count FROM compute_free_quota_reservations GROUP BY status")).rows
      : state.sqlite.prepare("SELECT status, COUNT(*) AS count FROM compute_free_quota_reservations GROUP BY status").all();
    const quotaBucketRows = isPostgresRuntime()
      ? (await getPg().query("SELECT window_kind, COUNT(*) AS count FROM compute_free_quota_buckets GROUP BY window_kind")).rows
      : state.sqlite.prepare("SELECT window_kind, COUNT(*) AS count FROM compute_free_quota_buckets GROUP BY window_kind").all();
    const activeCredentials = isPostgresRuntime()
      ? Number((await getPg().query(
          "SELECT COUNT(*) AS count FROM compute_node_credentials WHERE status='active' AND expires_at_ms>$1",
          [now],
        )).rows[0]?.count ?? 0)
      : Number((state.sqlite.prepare(
          "SELECT COUNT(*) AS count FROM compute_node_credentials WHERE status='active' AND expires_at_ms>?",
        ).get(now) as any)?.count ?? 0);
    const online = isPostgresRuntime()
      ? Number((await getPg().query(
          "SELECT COUNT(*) AS count FROM compute_nodes WHERE status='approved' AND last_heartbeat_at_ms>=$1",
          [onlineSince],
        )).rows[0]?.count ?? 0)
      : Number((state.sqlite.prepare(
          "SELECT COUNT(*) AS count FROM compute_nodes WHERE status='approved' AND last_heartbeat_at_ms>=?",
        ).get(onlineSince) as any)?.count ?? 0);
    const reportedCapabilities = isPostgresRuntime()
      ? Number((await getPg().query("SELECT COUNT(*) AS count FROM compute_node_capabilities")).rows[0]?.count ?? 0)
      : Number((state.sqlite.prepare("SELECT COUNT(*) AS count FROM compute_node_capabilities").get() as any)?.count ?? 0);

    const nodes: Record<string, number> = { pending: 0, approved: 0, suspended: 0, revoked: 0, total: 0 };
    for (const row of nodeRows as any[]) {
      nodes[String(row.status)] = Number(row.count);
      nodes.total += Number(row.count);
    }
    const models: Record<string, number> = { pending_review: 0, approved: 0, disabled: 0, total: 0 };
    for (const row of modelRows as any[]) {
      models[String(row.status)] = Number(row.count);
      models.total += Number(row.count);
    }
    const jobs: Record<string, number> = {
      queued: 0, leased: 0, running: 0, succeeded: 0, failed: 0,
      cancelled: 0, expired: 0, outcome_unknown: 0, total: 0,
    };
    for (const row of jobRows as any[]) {
      jobs[String(row.status)] = Number(row.count);
      jobs.total += Number(row.count);
    }
    const artifacts: Record<string, number> = { pending_review: 0, verified: 0, rejected: 0, revoked: 0, total: 0 };
    for (const row of artifactRows as any[]) {
      artifacts[String(row.status)] = Number(row.count);
      artifacts.total += Number(row.count);
    }
    const quotaReservations: Record<string, number> = {
      reserved: 0, settled: 0, released: 0, outcome_unknown: 0, total: 0,
    };
    for (const row of quotaReservationRows as any[]) {
      quotaReservations[String(row.status)] = Number(row.count);
      quotaReservations.total += Number(row.count);
    }
    const quotaBuckets: Record<string, number> = { daily: 0, monthly: 0, total: 0 };
    for (const row of quotaBucketRows as any[]) {
      quotaBuckets[String(row.window_kind)] = Number(row.count);
      quotaBuckets.total += Number(row.count);
    }
    const quotaPolicy = computeFreeQuotaPolicy();
    const credits = await getComputeCreditsSummary();
    return c.json({
      ok: true,
      generatedAtMs: now,
      nodes: { ...nodes, online },
      credentials: { active: activeCredentials },
      capabilities: { reported: reportedCapabilities },
      models,
      jobs: { ...jobs, jobsEnabled: computeJobsEnabled() },
      artifacts: { ...artifacts, artifactsEnabled: computeArtifactsEnabled() },
      quota: {
        enabled: computeFreeQuotaEnabled(),
        policyConfigured: quotaPolicy !== null,
        dailyJobs: quotaPolicy?.dailyJobs ?? null,
        monthlyJobs: quotaPolicy?.monthlyJobs ?? null,
        reservations: quotaReservations,
        buckets: quotaBuckets,
      },
      credits: {
        enabled: computeCreditsEnabled(),
        maxRewardAmount: COMPUTE_CREDIT_MAX_REWARD,
        ...credits,
      },
    });
  } catch {
    return error(c, 503, "compute_admin_summary_unavailable");
  }
});

computeAdmin.get("/nodes", async (c) => {
  const now = Date.now();
  const onlineSince = now - computeHeartbeatOnlineWindowMs();
  try {
    const rows = isPostgresRuntime()
      ? (await getPg().query(
          `SELECT n.id, n.owner_user_id AS "ownerUserId", u.email AS "ownerEmail", n.status,
                  n.device_fingerprint_sha256 AS "fingerprintSha256",
                  n.last_heartbeat_at_ms AS "lastHeartbeatAtMs",
                  n.created_at_ms AS "createdAtMs", n.updated_at_ms AS "updatedAtMs",
                  c.agent_version AS "agentVersion", c.os AS "os", c.arch AS "arch",
                  c.cpu_cores AS "cpuCores", c.ram_mb AS "ramMb", c.gpu_count AS "gpuCount",
                  c.vram_total_mb AS "vramTotalMb", c.runtimes_json AS "runtimesJson",
                  c.observed_at_ms AS "capabilitiesObservedAtMs"
           FROM compute_nodes n
           LEFT JOIN users u ON u.id = n.owner_user_id
           LEFT JOIN compute_node_capabilities c ON c.node_id = n.id
           ORDER BY n.created_at_ms DESC LIMIT 200`,
        )).rows
      : state.sqlite.prepare(
          `SELECT n.id, n.owner_user_id AS "ownerUserId", u.email AS "ownerEmail", n.status,
                  n.device_fingerprint_sha256 AS "fingerprintSha256",
                  n.last_heartbeat_at_ms AS "lastHeartbeatAtMs",
                  n.created_at_ms AS "createdAtMs", n.updated_at_ms AS "updatedAtMs",
                  c.agent_version AS "agentVersion", c.os AS "os", c.arch AS "arch",
                  c.cpu_cores AS "cpuCores", c.ram_mb AS "ramMb", c.gpu_count AS "gpuCount",
                  c.vram_total_mb AS "vramTotalMb", c.runtimes_json AS "runtimesJson",
                  c.observed_at_ms AS "capabilitiesObservedAtMs"
           FROM compute_nodes n
           LEFT JOIN users u ON u.id = n.owner_user_id
           LEFT JOIN compute_node_capabilities c ON c.node_id = n.id
           ORDER BY n.created_at_ms DESC LIMIT 200`,
        ).all();
    const nodes = (rows as any[]).map((row) => ({
      id: row.id,
      ownerUserId: row.ownerUserId,
      ownerEmail: row.ownerEmail,
      status: row.status,
      fingerprintSha256: row.fingerprintSha256,
      lastHeartbeatAtMs: row.lastHeartbeatAtMs == null ? null : Number(row.lastHeartbeatAtMs),
      online: row.status === "approved" && Number(row.lastHeartbeatAtMs || 0) >= onlineSince,
      createdAtMs: Number(row.createdAtMs),
      updatedAtMs: Number(row.updatedAtMs),
      capabilities: row.agentVersion ? {
        agentVersion: row.agentVersion,
        os: row.os,
        arch: row.arch,
        cpuCores: Number(row.cpuCores),
        ramMb: Number(row.ramMb),
        gpuCount: Number(row.gpuCount),
        vramTotalMb: Number(row.vramTotalMb),
        runtimes: parseJson<string[]>(row.runtimesJson, []),
        observedAtMs: Number(row.capabilitiesObservedAtMs),
      } : null,
    }));
    return c.json({ ok: true, generatedAtMs: now, nodes });
  } catch {
    return error(c, 503, "compute_admin_nodes_unavailable");
  }
});

computeAdmin.get("/nodes/:id", async (c) => {
  const id = c.req.param("id");
  if (!UUID.test(id)) return error(c, 400, "invalid_node_id");
  const now = Date.now();
  const onlineSince = now - computeHeartbeatOnlineWindowMs();
  try {
    const node = isPostgresRuntime()
      ? (await getPg().query(
          `SELECT n.id, n.owner_user_id AS "ownerUserId", u.email AS "ownerEmail", n.status,
                  n.device_fingerprint_sha256 AS "fingerprintSha256",
                  n.consent_policy_version AS "consentPolicyVersion",
                  n.consented_at_ms AS "consentedAtMs",
                  n.last_heartbeat_at_ms AS "lastHeartbeatAtMs",
                  n.revoked_at_ms AS "revokedAtMs", n.revoke_reason AS "revokeReason",
                  n.created_at_ms AS "createdAtMs", n.updated_at_ms AS "updatedAtMs"
           FROM compute_nodes n LEFT JOIN users u ON u.id=n.owner_user_id WHERE n.id=$1 LIMIT 1`,
          [id],
        )).rows[0]
      : state.sqlite.prepare(
          `SELECT n.id, n.owner_user_id AS "ownerUserId", u.email AS "ownerEmail", n.status,
                  n.device_fingerprint_sha256 AS "fingerprintSha256",
                  n.consent_policy_version AS "consentPolicyVersion",
                  n.consented_at_ms AS "consentedAtMs",
                  n.last_heartbeat_at_ms AS "lastHeartbeatAtMs",
                  n.revoked_at_ms AS "revokedAtMs", n.revoke_reason AS "revokeReason",
                  n.created_at_ms AS "createdAtMs", n.updated_at_ms AS "updatedAtMs"
           FROM compute_nodes n LEFT JOIN users u ON u.id=n.owner_user_id WHERE n.id=? LIMIT 1`,
        ).get(id) as any;
    if (!node) return error(c, 404, "compute_node_not_found");

    const capabilities = isPostgresRuntime()
      ? (await getPg().query(
          `SELECT agent_version AS "agentVersion", os, arch, cpu_cores AS "cpuCores",
                  ram_mb AS "ramMb", gpu_count AS "gpuCount", vram_total_mb AS "vramTotalMb",
                  runtimes_json AS "runtimesJson", report_json AS "reportJson",
                  observed_at_ms AS "observedAtMs", updated_at_ms AS "updatedAtMs"
           FROM compute_node_capabilities WHERE node_id=$1 LIMIT 1`,
          [id],
        )).rows[0] ?? null
      : state.sqlite.prepare(
          `SELECT agent_version AS "agentVersion", os, arch, cpu_cores AS "cpuCores",
                  ram_mb AS "ramMb", gpu_count AS "gpuCount", vram_total_mb AS "vramTotalMb",
                  runtimes_json AS "runtimesJson", report_json AS "reportJson",
                  observed_at_ms AS "observedAtMs", updated_at_ms AS "updatedAtMs"
           FROM compute_node_capabilities WHERE node_id=? LIMIT 1`,
        ).get(id) ?? null;

    const heartbeats = isPostgresRuntime()
      ? (await getPg().query(
          `SELECT id, agent_version AS "agentVersion", available_vram_mb AS "availableVramMb",
                  active_jobs AS "activeJobs", load_pct AS "loadPct", state,
                  observed_at_ms AS "observedAtMs"
           FROM compute_node_heartbeats WHERE node_id=$1 ORDER BY observed_at_ms DESC LIMIT 20`,
          [id],
        )).rows
      : state.sqlite.prepare(
          `SELECT id, agent_version AS "agentVersion", available_vram_mb AS "availableVramMb",
                  active_jobs AS "activeJobs", load_pct AS "loadPct", state,
                  observed_at_ms AS "observedAtMs"
           FROM compute_node_heartbeats WHERE node_id=? ORDER BY observed_at_ms DESC LIMIT 20`,
        ).all(id);

    const credentials = isPostgresRuntime()
      ? (await getPg().query(
          `SELECT id, token_prefix AS "tokenPrefix", status, expires_at_ms AS "expiresAtMs",
                  created_at_ms AS "createdAtMs", last_used_at_ms AS "lastUsedAtMs",
                  revoked_at_ms AS "revokedAtMs", revoke_reason AS "revokeReason"
           FROM compute_node_credentials WHERE node_id=$1 ORDER BY created_at_ms DESC LIMIT 10`,
          [id],
        )).rows
      : state.sqlite.prepare(
          `SELECT id, token_prefix AS "tokenPrefix", status, expires_at_ms AS "expiresAtMs",
                  created_at_ms AS "createdAtMs", last_used_at_ms AS "lastUsedAtMs",
                  revoked_at_ms AS "revokedAtMs", revoke_reason AS "revokeReason"
           FROM compute_node_credentials WHERE node_id=? ORDER BY created_at_ms DESC LIMIT 10`,
        ).all(id);

    const events = isPostgresRuntime()
      ? (await getPg().query(
          `SELECT id, event_type AS "eventType", reason, metadata_json AS "metadataJson",
                  created_at_ms AS "createdAtMs"
           FROM compute_node_events WHERE node_id=$1 ORDER BY created_at_ms DESC LIMIT 20`,
          [id],
        )).rows
      : state.sqlite.prepare(
          `SELECT id, event_type AS "eventType", reason, metadata_json AS "metadataJson",
                  created_at_ms AS "createdAtMs"
           FROM compute_node_events WHERE node_id=? ORDER BY created_at_ms DESC LIMIT 20`,
        ).all(id);

    const credentialEvents = isPostgresRuntime()
      ? (await getPg().query(
          `SELECT id, credential_id AS "credentialId", event_type AS "eventType", reason,
                  metadata_json AS "metadataJson", created_at_ms AS "createdAtMs"
           FROM compute_node_credential_events WHERE node_id=$1 ORDER BY created_at_ms DESC LIMIT 20`,
          [id],
        )).rows
      : state.sqlite.prepare(
          `SELECT id, credential_id AS "credentialId", event_type AS "eventType", reason,
                  metadata_json AS "metadataJson", created_at_ms AS "createdAtMs"
           FROM compute_node_credential_events WHERE node_id=? ORDER BY created_at_ms DESC LIMIT 20`,
        ).all(id);

    const capabilitiesView = capabilities ? (() => {
      const { runtimesJson, reportJson, ...rest } = capabilities;
      return {
        ...rest,
        cpuCores: Number(rest.cpuCores),
        ramMb: Number(rest.ramMb),
        gpuCount: Number(rest.gpuCount),
        vramTotalMb: Number(rest.vramTotalMb),
        observedAtMs: Number(rest.observedAtMs),
        updatedAtMs: Number(rest.updatedAtMs),
        runtimes: parseJson<string[]>(runtimesJson, []),
        report: parseJson<Record<string, unknown>>(reportJson, {}),
      };
    })() : null;
    return c.json({
      ok: true,
      node: {
        ...node,
        consentedAtMs: Number(node.consentedAtMs),
        lastHeartbeatAtMs: node.lastHeartbeatAtMs == null ? null : Number(node.lastHeartbeatAtMs),
        revokedAtMs: node.revokedAtMs == null ? null : Number(node.revokedAtMs),
        createdAtMs: Number(node.createdAtMs),
        updatedAtMs: Number(node.updatedAtMs),
        online: node.status === "approved" && Number(node.lastHeartbeatAtMs || 0) >= onlineSince,
      },
      capabilities: capabilitiesView,
      heartbeats: (heartbeats as any[]).map((heartbeat) => ({
        ...heartbeat,
        availableVramMb: Number(heartbeat.availableVramMb),
        activeJobs: Number(heartbeat.activeJobs),
        loadPct: Number(heartbeat.loadPct),
        observedAtMs: Number(heartbeat.observedAtMs),
      })),
      credentials: (credentials as any[]).map((credential) => ({
        ...credential,
        expiresAtMs: Number(credential.expiresAtMs),
        createdAtMs: Number(credential.createdAtMs),
        lastUsedAtMs: credential.lastUsedAtMs == null ? null : Number(credential.lastUsedAtMs),
        revokedAtMs: credential.revokedAtMs == null ? null : Number(credential.revokedAtMs),
      })),
      events: (events as any[]).map(({ metadataJson, ...event }) => ({
        ...event,
        metadata: parseJson<Record<string, unknown>>(metadataJson, {}),
      })),
      credentialEvents: (credentialEvents as any[]).map(({ metadataJson, ...event }) => ({
        ...event,
        metadata: parseJson<Record<string, unknown>>(metadataJson, {}),
      })),
    });
  } catch {
    return error(c, 503, "compute_admin_node_unavailable");
  }
});

computeAdmin.get("/models", async (c) => {
  try {
    const rows = isPostgresRuntime()
      ? (await getPg().query("SELECT * FROM compute_models ORDER BY updated_at_ms DESC LIMIT 200")).rows
      : state.sqlite.prepare("SELECT * FROM compute_models ORDER BY updated_at_ms DESC LIMIT 200").all();
    return c.json({ ok: true, models: (rows as any[]).map((row) => ({
      ...mapComputeModelRow(row),
      licenseEvidence: row.license_evidence ?? null,
    })) });
  } catch {
    return error(c, 503, "compute_admin_models_unavailable");
  }
});

computeAdmin.post("/models", requirePermission("admin:write"), async (c) => {
  const parsed = await readJsonBodySafe(c);
  if (!parsed.ok) return error(c, 400, parsed.error);
  const body = object(parsed.data);
  if (!body) return error(c, 400, "invalid_model_payload");

  const id = text(body.id, 2, 64);
  if (!id || !MODEL_ID.test(id)) return error(c, 400, "invalid_model_id");
  const name = text(body.name, 1, 120);
  const version = text(body.version, 1, 64);
  const license = text(body.license, 1, 64);
  if (!name) return error(c, 400, "invalid_model_name");
  if (!version || !MODEL_VERSION.test(version)) return error(c, 400, "invalid_model_version");
  if (!license) return error(c, 400, "invalid_model_license");

  const licenseUrlRaw = has(body, "licenseUrl") ? optionalText(body.licenseUrl, 500) : null;
  if (licenseUrlRaw === undefined) return error(c, 400, "invalid_model_license_url");
  const licenseEvidenceRaw = has(body, "licenseEvidence") ? optionalText(body.licenseEvidence, 2000) : null;
  if (licenseEvidenceRaw === undefined) return error(c, 400, "invalid_model_license_evidence");
  const artifactSha256 = body.artifactSha256 === null ? null : text(body.artifactSha256, 64, 64);
  if (body.artifactSha256 !== null && body.artifactSha256 !== undefined && artifactSha256 === null) {
    return error(c, 400, "invalid_model_artifact_sha256");
  }
  const sizeBytes = has(body, "sizeBytes") ? optionalInteger(body.sizeBytes, 1, 1_099_511_627_776) : null;
  if (sizeBytes === undefined) return error(c, 400, "invalid_model_size_bytes");
  const contextLength = has(body, "contextLength") ? optionalInteger(body.contextLength, 1, 10_000_000) : null;
  if (contextLength === undefined) return error(c, 400, "invalid_model_context_length");
  const minVramMb = has(body, "minVramMb") ? optionalInteger(body.minVramMb, 1, 1_000_000) : null;
  if (minVramMb === undefined) return error(c, 400, "invalid_model_min_vram_mb");
  const runtime = body.runtime === null ? null : text(body.runtime, 1, 16);
  if (body.runtime !== null && body.runtime !== undefined && (!runtime || !COMPUTE_MODEL_RUNTIMES.has(runtime))) {
    return error(c, 400, "invalid_model_runtime");
  }
  const capabilities = has(body, "capabilities") ? parseCapabilities(body.capabilities) : [];
  if (!capabilities) return error(c, 400, "invalid_model_capabilities");

  const existing = await loadModel(id);
  if (existing) return error(c, 409, "compute_model_already_exists");

  const user = c.get("user");
  const now = Date.now();
  const fields: ModelFields = {
    name,
    version,
    license,
    licenseUrl: licenseUrlRaw ?? null,
    licenseVerified: false,
    licenseEvidence: licenseEvidenceRaw ?? null,
    artifactSha256: artifactSha256 ?? null,
    sizeBytes: sizeBytes ?? null,
    contextLength: contextLength ?? null,
    minVramMb: minVramMb ?? null,
    runtime: runtime ?? null,
    capabilities,
    status: "pending_review",
    approvedByUserId: null,
    approvedAtMs: null,
    disabledReason: null,
  };
  const validation = validateModel(fields);
  if (validation) return error(c, 400, validation);

  const params = [id, ...modelParams(fields, now).slice(0, 12), "pending_review", user.id, now, now];
  const event: ModelEventInput = {
    modelId: id,
    actorUserId: user.id,
    eventType: "registered",
    reason: null,
    metadata: { status: "pending_review", runtime: fields.runtime, capabilities: fields.capabilities },
    now,
  };
  try {
    if (isPostgresRuntime()) {
      const client = await getPg().connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `INSERT INTO compute_models(
             id, name, version, license, license_url, license_verified, license_evidence,
             artifact_sha256, size_bytes, context_length, min_vram_mb, runtime,
             capabilities_json, status, created_by_user_id, created_at_ms, updated_at_ms
           ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,$16,$17)`,
          params,
        );
        await insertModelEventPg(client, event);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    } else {
      state.sqlite.transaction(() => {
        state.sqlite.prepare(
          `INSERT INTO compute_models(
             id, name, version, license, license_url, license_verified, license_evidence,
             artifact_sha256, size_bytes, context_length, min_vram_mb, runtime,
             capabilities_json, status, created_by_user_id, created_at_ms, updated_at_ms
           ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        ).run(...params);
        insertModelEventSqlite(event);
      }).immediate();
    }
    const created = await loadModel(id);
    return c.json({ ok: true, model: { ...mapComputeModelRow(created), licenseEvidence: created.license_evidence ?? null } }, 201);
  } catch (err: any) {
    if (err?.code === "23505" || /UNIQUE constraint failed/.test(String(err?.message))) {
      return error(c, 409, "compute_model_already_exists");
    }
    return error(c, 503, "compute_admin_model_create_unavailable");
  }
});

computeAdmin.patch("/models/:id", requirePermission("admin:write"), async (c) => {
  const id = c.req.param("id");
  if (!MODEL_ID.test(id)) return error(c, 400, "invalid_model_id");
  const parsed = await readJsonBodySafe(c);
  if (!parsed.ok) return error(c, 400, parsed.error);
  const body = object(parsed.data);
  if (!body) return error(c, 400, "invalid_model_payload");
  if (Object.keys(body).length === 0) return error(c, 400, "empty_model_update");

  const existing = await loadModel(id);
  if (!existing) return error(c, 404, "compute_model_not_found");
  const previous = fieldsFromRow(existing);
  const next: ModelFields = { ...previous, capabilities: [...previous.capabilities] };

  if (has(body, "name")) {
    const value = text(body.name, 1, 120);
    if (!value) return error(c, 400, "invalid_model_name");
    next.name = value;
  }
  if (has(body, "version")) {
    const value = text(body.version, 1, 64);
    if (!value || !MODEL_VERSION.test(value)) return error(c, 400, "invalid_model_version");
    next.version = value;
  }
  if (has(body, "license")) {
    const value = text(body.license, 1, 64);
    if (!value) return error(c, 400, "invalid_model_license");
    next.license = value;
  }
  if (has(body, "licenseUrl")) {
    const value = optionalText(body.licenseUrl, 500);
    if (value === undefined) return error(c, 400, "invalid_model_license_url");
    next.licenseUrl = value;
  }
  if (has(body, "licenseEvidence")) {
    const value = optionalText(body.licenseEvidence, 2000);
    if (value === undefined) return error(c, 400, "invalid_model_license_evidence");
    next.licenseEvidence = value;
  }
  if (has(body, "licenseVerified")) {
    if (typeof body.licenseVerified !== "boolean") return error(c, 400, "invalid_model_license_verified");
    next.licenseVerified = body.licenseVerified;
  }
  if (has(body, "artifactSha256")) {
    if (body.artifactSha256 === null) next.artifactSha256 = null;
    else {
      const value = text(body.artifactSha256, 64, 64);
      if (!value || !SHA256.test(value)) return error(c, 400, "invalid_model_artifact_sha256");
      next.artifactSha256 = value;
    }
  }
  if (has(body, "sizeBytes")) {
    const value = optionalInteger(body.sizeBytes, 1, 1_099_511_627_776);
    if (value === undefined) return error(c, 400, "invalid_model_size_bytes");
    next.sizeBytes = value;
  }
  if (has(body, "contextLength")) {
    const value = optionalInteger(body.contextLength, 1, 10_000_000);
    if (value === undefined) return error(c, 400, "invalid_model_context_length");
    next.contextLength = value;
  }
  if (has(body, "minVramMb")) {
    const value = optionalInteger(body.minVramMb, 1, 1_000_000);
    if (value === undefined) return error(c, 400, "invalid_model_min_vram_mb");
    next.minVramMb = value;
  }
  if (has(body, "runtime")) {
    if (body.runtime === null) next.runtime = null;
    else {
      const value = text(body.runtime, 1, 16);
      if (!value || !COMPUTE_MODEL_RUNTIMES.has(value)) return error(c, 400, "invalid_model_runtime");
      next.runtime = value;
    }
  }
  if (has(body, "capabilities")) {
    const value = parseCapabilities(body.capabilities);
    if (!value) return error(c, 400, "invalid_model_capabilities");
    next.capabilities = value;
  }

  const materialChange =
    next.version !== previous.version ||
    next.license !== previous.license ||
    next.artifactSha256 !== previous.artifactSha256 ||
    next.sizeBytes !== previous.sizeBytes ||
    next.runtime !== previous.runtime;

  if (has(body, "status")) {
    if (typeof body.status !== "string" || !COMPUTE_MODEL_STATUSES.has(body.status)) {
      return error(c, 400, "invalid_model_status");
    }
    next.status = body.status;
  } else if (previous.status === "approved" && materialChange) {
    // A verified artifact cannot be silently replaced. A material change needs
    // an explicit re-approval in the same request.
    next.status = "pending_review";
  }

  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : "";
  const user = c.get("user");
  const now = Date.now();

  if (next.status === "approved") {
    if (previous.status !== "approved" || materialChange) {
      next.approvedByUserId = user.id;
      next.approvedAtMs = now;
    }
    next.disabledReason = null;
  } else if (next.status === "disabled") {
    next.disabledReason = reason || previous.disabledReason || null;
  } else {
    next.approvedByUserId = null;
    next.approvedAtMs = null;
    next.disabledReason = null;
  }

  const validation = validateModel(next);
  if (validation) return error(c, 400, validation);

  const eventType = next.status === "approved" && previous.status !== "approved"
    ? "approved"
    : next.status === "disabled" && previous.status !== "disabled"
      ? "disabled"
      : "updated";
  const event: ModelEventInput = {
    modelId: id,
    actorUserId: user.id,
    eventType,
    reason: reason || null,
    metadata: {
      previousStatus: previous.status,
      status: next.status,
      materialChange,
      licenseVerified: next.licenseVerified,
    },
    now,
  };
  try {
    if (isPostgresRuntime()) {
      const client = await getPg().connect();
      try {
        await client.query("BEGIN");
        const result = await client.query(
          `UPDATE compute_models SET
             name=$1, version=$2, license=$3, license_url=$4, license_verified=$5,
             license_evidence=$6, artifact_sha256=$7, size_bytes=$8, context_length=$9,
             min_vram_mb=$10, runtime=$11, capabilities_json=$12::jsonb, status=$13,
             approved_by_user_id=$14, approved_at_ms=$15, disabled_reason=$16, updated_at_ms=$17
           WHERE id=$18 RETURNING id`,
          [...modelParams(next, now), id],
        );
        if (result.rowCount !== 1) throw Object.assign(new Error("not_found"), { code: "not_found" });
        await insertModelEventPg(client, event);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    } else {
      state.sqlite.transaction(() => {
        const result = state.sqlite.prepare(
          `UPDATE compute_models SET
             name=?, version=?, license=?, license_url=?, license_verified=?,
             license_evidence=?, artifact_sha256=?, size_bytes=?, context_length=?,
             min_vram_mb=?, runtime=?, capabilities_json=?, status=?,
             approved_by_user_id=?, approved_at_ms=?, disabled_reason=?, updated_at_ms=?
           WHERE id=?`,
        ).run(...modelParams(next, now), id);
        if (result.changes !== 1) throw Object.assign(new Error("not_found"), { code: "not_found" });
        insertModelEventSqlite(event);
      }).immediate();
    }
    const updated = await loadModel(id);
    return c.json({ ok: true, model: { ...mapComputeModelRow(updated), licenseEvidence: updated.license_evidence ?? null } });
  } catch (err: any) {
    if (err?.code === "not_found") return error(c, 404, "compute_model_not_found");
    return error(c, 503, "compute_admin_model_update_unavailable");
  }
});

computeAdmin.get("/artifacts", async (c) => {
  if (!computeArtifactsEnabled()) return error(c, 503, "compute_artifacts_disabled");
  const modelId = c.req.query("modelId")?.trim() || null;
  if (modelId && !MODEL_ID.test(modelId)) return error(c, 400, "invalid_artifact_model_id");
  const statusRaw = c.req.query("status")?.trim() || null;
  if (statusRaw && !COMPUTE_ARTIFACT_STATUSES.has(statusRaw)) return error(c, 400, "invalid_artifact_status");
  const limit = Number(c.req.query("limit") ?? 50);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) return error(c, 400, "invalid_artifact_limit");
  try {
    return c.json({ ok: true, artifacts: await listComputeArtifacts({ modelId, status: statusRaw, limit }) });
  } catch {
    return error(c, 503, "compute_admin_artifacts_unavailable");
  }
});

computeAdmin.post("/models/:id/artifacts", requirePermission("admin:write"), async (c) => {
  if (!computeArtifactsEnabled()) return error(c, 503, "compute_artifacts_disabled");
  const modelId = c.req.param("id");
  if (!MODEL_ID.test(modelId)) return error(c, 400, "invalid_artifact_model_id");
  const parsed = await readJsonBodySafe(c);
  if (!parsed.ok) return error(c, 400, parsed.error);
  const body = object(parsed.data);
  if (!body) return error(c, 400, "invalid_artifact_payload");

  const artifactSha256 = text(body.artifactSha256, 64, 64);
  if (!artifactSha256 || !SHA256.test(artifactSha256)) return error(c, 400, "invalid_artifact_sha256");
  const sizeBytes = integer(body.sizeBytes, 1, 1_099_511_627_776);
  if (sizeBytes === null) return error(c, 400, "invalid_artifact_size_bytes");
  const storageKey = text(body.storageKey, 1, 512);
  if (!storageKey) return error(c, 400, "invalid_artifact_storage_key");
  let metadata: Record<string, unknown> | null = null;
  if (has(body, "metadata")) {
    metadata = object(body.metadata);
    if (!metadata) return error(c, 400, "invalid_artifact_metadata");
    if (Buffer.byteLength(JSON.stringify(metadata), "utf8") > 8_192) return error(c, 400, "invalid_artifact_metadata");
  }

  const user = c.get("user");
  const created = await createComputeArtifact({
    modelId,
    artifactSha256,
    sizeBytes,
    storageKey,
    metadata,
    actorUserId: user.id,
  });
  if (!created.ok) {
    if (created.error === "model_not_found") return error(c, 404, "compute_artifact_model_not_found");
    if (created.error === "artifact_mismatch") return error(c, 409, "compute_artifact_mismatch");
    if (created.error === "conflict") return error(c, 409, "compute_artifact_conflict");
    return error(c, 503, "compute_artifact_create_unavailable");
  }
  return c.json({ ok: true, artifact: created.artifact, idempotent: created.idempotent }, created.idempotent ? 200 : 201);
});

computeAdmin.post("/artifacts/:id/verify", requirePermission("admin:write"), async (c) => {
  if (!computeArtifactsEnabled()) return error(c, 503, "compute_artifacts_disabled");
  const id = c.req.param("id");
  if (!UUID.test(id)) return error(c, 400, "invalid_artifact_id");
  const user = c.get("user");
  const verified = await verifyComputeArtifact({ artifactId: id, actorUserId: user.id });
  if (!verified.ok) {
    if (verified.error === "not_found") return error(c, 404, "compute_artifact_not_found");
    if (verified.error === "artifact_mismatch") return error(c, 409, "compute_artifact_mismatch");
    if (verified.error === "not_pending") return error(c, 409, "compute_artifact_not_pending");
    return error(c, 503, "compute_artifact_verify_unavailable");
  }
  return c.json({ ok: true, artifact: verified.artifact, idempotent: verified.idempotent });
});

computeAdmin.post("/artifacts/:id/revoke", requirePermission("admin:write"), async (c) => {
  if (!computeArtifactsEnabled()) return error(c, 503, "compute_artifacts_disabled");
  const id = c.req.param("id");
  if (!UUID.test(id)) return error(c, 400, "invalid_artifact_id");
  const parsed = await readJsonBodySafe(c);
  if (!parsed.ok) return error(c, 400, parsed.error);
  const body = object(parsed.data) ?? {};
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : null;
  const user = c.get("user");
  const revoked = await revokeComputeArtifact({ artifactId: id, actorUserId: user.id, reason });
  if (!revoked.ok) {
    if (revoked.error === "not_found") return error(c, 404, "compute_artifact_not_found");
    if (revoked.error === "not_verified") return error(c, 409, "compute_artifact_not_verified");
    return error(c, 503, "compute_artifact_revoke_unavailable");
  }
  return c.json({ ok: true, artifact: revoked.artifact, idempotent: revoked.idempotent });
});

computeAdmin.get("/jobs", async (c) => {
  const statusRaw = c.req.query("status");
  const status = statusRaw ? statusRaw.trim() : null;
  if (status && !COMPUTE_JOB_STATUSES.has(status)) return error(c, 400, "invalid_job_status");
  const limit = Number(c.req.query("limit") ?? 50);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) return error(c, 400, "invalid_job_limit");
  try {
    return c.json({ ok: true, jobs: await listComputeJobs({ status, limit }) });
  } catch {
    return error(c, 503, "compute_admin_jobs_unavailable");
  }
});

computeAdmin.get("/jobs/:id", async (c) => {
  const id = c.req.param("id");
  if (!UUID.test(id)) return error(c, 400, "invalid_job_id");
  try {
    const job = await getComputeJob(id);
    if (!job) return error(c, 404, "compute_job_not_found");
    return c.json({ ok: true, job, events: await listComputeJobEvents(id, 50) });
  } catch {
    return error(c, 503, "compute_admin_job_unavailable");
  }
});

computeAdmin.post("/jobs", requirePermission("admin:write"), async (c) => {
  if (!computeJobsEnabled()) return error(c, 503, "compute_jobs_disabled");
  const parsed = await readJsonBodySafe(c);
  if (!parsed.ok) return error(c, 400, parsed.error);
  const body = object(parsed.data);
  if (!body) return error(c, 400, "invalid_job_payload");

  const modelId = text(body.modelId, 2, 64);
  if (!modelId || !MODEL_ID.test(modelId)) return error(c, 400, "invalid_job_model_id");
  const request = object(body.request);
  if (!request) return error(c, 400, "invalid_job_request");
  const idempotencyKey = has(body, "idempotencyKey") ? optionalText(body.idempotencyKey, 128) : null;
  if (idempotencyKey === undefined) return error(c, 400, "invalid_job_idempotency_key");

  let priority = 0;
  if (has(body, "priority")) {
    const parsedPriority = integer(body.priority, -100, 100);
    if (parsedPriority === null) return error(c, 400, "invalid_job_priority");
    priority = parsedPriority;
  }
  let maxAttempts = 1;
  if (has(body, "maxAttempts")) {
    const parsedAttempts = integer(body.maxAttempts, 1, 10);
    if (parsedAttempts === null) return error(c, 400, "invalid_job_max_attempts");
    maxAttempts = parsedAttempts;
  }

  const user = c.get("user");
  const created = await createComputeJob({
    userId: user.id,
    modelId,
    request,
    idempotencyKey: idempotencyKey ?? null,
    priority,
    maxAttempts,
  });
  if (!created.ok) {
    if (created.error === "model_not_found") return error(c, 404, "compute_job_model_not_found");
    if (created.error === "model_not_approved") return error(c, 409, "compute_job_model_not_approved");
    if (created.error === "model_runtime_unavailable") return error(c, 409, "compute_job_model_runtime_unavailable");
    if (created.error === "invalid_request") return error(c, 400, "compute_job_invalid_request");
    if (created.error === "conflict") return error(c, 409, "compute_job_conflict");
    return error(c, 503, "compute_job_unavailable");
  }
  return c.json({ ok: true, job: created.job, idempotent: created.idempotent }, created.idempotent ? 200 : 201);
});

computeAdmin.post("/jobs/:id/cancel", requirePermission("admin:write"), async (c) => {
  if (!computeJobsEnabled()) return error(c, 503, "compute_jobs_disabled");
  const id = c.req.param("id");
  if (!UUID.test(id)) return error(c, 400, "invalid_job_id");
  const parsed = await readJsonBodySafe(c);
  if (!parsed.ok) return error(c, 400, parsed.error);
  const body = object(parsed.data) ?? {};
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : null;
  const user = c.get("user");
  const cancelled = await cancelComputeJob({ jobId: id, actorUserId: user.id, reason });
  if (!cancelled.ok) {
    if (cancelled.error === "not_found") return error(c, 404, "compute_job_not_found");
    if (cancelled.error === "terminal") return error(c, 409, "compute_job_terminal");
    return error(c, 503, "compute_job_cancel_unavailable");
  }
  return c.json({ ok: true, jobId: id, status: "cancelled", idempotent: cancelled.idempotent });
});
