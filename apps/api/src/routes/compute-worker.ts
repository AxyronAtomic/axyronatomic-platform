import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { readJsonBodySafe } from "../lib/safe-json.ts";
import { getPg, isPostgresRuntime, state } from "../lib/state.ts";
import { requireComputeNode, type ComputeWorkerContext } from "../middleware/compute-node-auth.ts";
import { computeJobsEnabled } from "../lib/compute-flags.ts";
import {
  COMPUTE_LEASE_TOKEN_PATTERN,
  completeComputeJob,
  failComputeJob,
  pollComputeJobForNode,
  renewComputeJobLease,
} from "../lib/compute-jobs.ts";

export const computeWorker = new Hono<ComputeWorkerContext>();
computeWorker.use("*", requireComputeNode);

// Job polling is a separate fail-closed surface. A worker can authenticate for
// heartbeat/capabilities while jobs remain disabled.
computeWorker.use("/jobs/*", async (c, next) => {
  if (!computeJobsEnabled()) {
    return c.json({ ok: false, error: "compute_jobs_disabled", ...(c.res.headers.get("x-request-id") ? { requestId: c.res.headers.get("x-request-id") } : {}) }, 503);
  }
  await next();
});

const RUNTIMES = new Set(["llama.cpp", "vllm"]);
const STATES = new Set(["idle", "busy", "degraded"]);
const MAX_REPORT_BYTES = 64_000;
const HEARTBEAT_INTERVAL_MS = 30_000;

function rid(c: any): string | undefined {
  return c.res.headers.get("x-request-id") || undefined;
}

function error(c: any, status: number, code: string, extra: Record<string, unknown> = {}) {
  return c.json({ ok: false, error: code, ...extra, ...(rid(c) ? { requestId: rid(c) } : {}) }, status);
}

function text(value: unknown, min: number, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length >= min && trimmed.length <= max ? trimmed : null;
}

function integer(value: unknown, min: number, max: number): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : null;
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

computeWorker.get("/status", async (c) => {
  const node = c.get("computeNode");
  try {
    const row = isPostgresRuntime()
      ? (await getPg().query(
          `SELECT n.last_heartbeat_at_ms AS "lastHeartbeatAtMs",
                  c.observed_at_ms AS "capabilitiesUpdatedAtMs"
           FROM compute_nodes n
           LEFT JOIN compute_node_capabilities c ON c.node_id = n.id
           WHERE n.id = $1 LIMIT 1`,
          [node.id],
        )).rows[0]
      : state.sqlite.prepare(
          `SELECT n.last_heartbeat_at_ms AS lastHeartbeatAtMs,
                  c.observed_at_ms AS capabilitiesUpdatedAtMs
           FROM compute_nodes n
           LEFT JOIN compute_node_capabilities c ON c.node_id = n.id
           WHERE n.id = ? LIMIT 1`,
        ).get(node.id) as any;
    return c.json({
      ok: true,
      node: { id: node.id, status: "approved" },
      credentialId: c.get("computeCredentialId"),
      lastHeartbeatAtMs: row?.lastHeartbeatAtMs == null ? null : Number(row.lastHeartbeatAtMs),
      capabilitiesUpdatedAtMs: row?.capabilitiesUpdatedAtMs == null ? null : Number(row.capabilitiesUpdatedAtMs),
      heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS,
      jobsEnabled: computeJobsEnabled(),
      executionEnabled: false,
    });
  } catch {
    return error(c, 503, "compute_worker_status_unavailable");
  }
});

computeWorker.post("/capabilities", async (c) => {
  const parsed = await readJsonBodySafe(c);
  if (!parsed.ok) return error(c, 400, parsed.error);
  const body = object(parsed.data);
  if (!body) return error(c, 400, "invalid_capabilities_payload");

  const agentVersion = text(body.agentVersion, 1, 64);
  const os = text(body.os, 1, 64);
  const arch = text(body.arch, 1, 32);
  const cpuCores = integer(body.cpuCores, 0, 1024);
  const ramMb = integer(body.ramMb, 0, 16_777_216);
  const gpuCount = integer(body.gpuCount, 0, 64);
  const vramTotalMb = integer(body.vramTotalMb, 0, 16_777_216);
  const report = object(body.report);
  if (!agentVersion || !os || !arch || cpuCores === null || ramMb === null || gpuCount === null || vramTotalMb === null || !report) {
    return error(c, 400, "invalid_capabilities_payload");
  }
  if (!Array.isArray(body.runtimes) || body.runtimes.length > 4) {
    return error(c, 400, "invalid_capabilities_runtimes");
  }
  const runtimes: string[] = [];
  for (const candidate of body.runtimes) {
    if (typeof candidate !== "string" || !RUNTIMES.has(candidate) || runtimes.includes(candidate)) {
      return error(c, 400, "invalid_capabilities_runtimes");
    }
    runtimes.push(candidate);
  }
  const reportJson = JSON.stringify(report);
  if (Buffer.byteLength(reportJson, "utf8") > MAX_REPORT_BYTES) {
    return error(c, 413, "capabilities_report_too_large");
  }
  const runtimesJson = JSON.stringify(runtimes);
  const now = Date.now();
  const node = c.get("computeNode");
  try {
    if (isPostgresRuntime()) {
      await getPg().query(
        `INSERT INTO compute_node_capabilities(
           node_id, agent_version, os, arch, cpu_cores, ram_mb, gpu_count, vram_total_mb,
           runtimes_json, report_json, observed_at_ms, created_at_ms, updated_at_ms
         ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11,$12,$12)
         ON CONFLICT (node_id) DO UPDATE SET
           agent_version=EXCLUDED.agent_version, os=EXCLUDED.os, arch=EXCLUDED.arch,
           cpu_cores=EXCLUDED.cpu_cores, ram_mb=EXCLUDED.ram_mb,
           gpu_count=EXCLUDED.gpu_count, vram_total_mb=EXCLUDED.vram_total_mb,
           runtimes_json=EXCLUDED.runtimes_json, report_json=EXCLUDED.report_json,
           observed_at_ms=EXCLUDED.observed_at_ms, updated_at_ms=EXCLUDED.updated_at_ms`,
        [node.id, agentVersion, os, arch, cpuCores, ramMb, gpuCount, vramTotalMb, runtimesJson, reportJson, now, now],
      );
    } else {
      state.sqlite.prepare(
        `INSERT INTO compute_node_capabilities(
           node_id, agent_version, os, arch, cpu_cores, ram_mb, gpu_count, vram_total_mb,
           runtimes_json, report_json, observed_at_ms, created_at_ms, updated_at_ms
         ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(node_id) DO UPDATE SET
           agent_version=excluded.agent_version, os=excluded.os, arch=excluded.arch,
           cpu_cores=excluded.cpu_cores, ram_mb=excluded.ram_mb,
           gpu_count=excluded.gpu_count, vram_total_mb=excluded.vram_total_mb,
           runtimes_json=excluded.runtimes_json, report_json=excluded.report_json,
           observed_at_ms=excluded.observed_at_ms, updated_at_ms=excluded.updated_at_ms`,
      ).run(node.id, agentVersion, os, arch, cpuCores, ramMb, gpuCount, vramTotalMb, runtimesJson, reportJson, now, now, now);
    }
    return c.json({
      ok: true,
      accepted: true,
      verification: "reported_unverified",
      observedAtMs: now,
      nodeId: node.id,
      runtimes,
    });
  } catch {
    return error(c, 503, "compute_capabilities_unavailable");
  }
});

computeWorker.post("/heartbeat", async (c) => {
  const parsed = await readJsonBodySafe(c);
  if (!parsed.ok) return error(c, 400, parsed.error);
  const body = object(parsed.data);
  if (!body) return error(c, 400, "invalid_heartbeat_payload");

  const agentVersion = text(body.agentVersion, 1, 64);
  const availableVramMb = integer(body.availableVramMb, 0, 16_777_216);
  const activeJobs = integer(body.activeJobs, 0, 1024);
  const loadPct = integer(body.loadPct, 0, 100);
  const heartbeatState = typeof body.state === "string" && STATES.has(body.state) ? body.state : null;
  if (!agentVersion || availableVramMb === null || activeJobs === null || loadPct === null || !heartbeatState) {
    return error(c, 400, "invalid_heartbeat_payload");
  }
  const node = c.get("computeNode");
  const now = Date.now();
  const heartbeatId = randomUUID();

  try {
    if (isPostgresRuntime()) {
      const client = await getPg().connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `INSERT INTO compute_node_heartbeats(
             id, node_id, agent_version, available_vram_mb, active_jobs, load_pct, state, observed_at_ms, created_at_ms
           ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8)`,
          [heartbeatId, node.id, agentVersion, availableVramMb, activeJobs, loadPct, heartbeatState, now],
        );
        const updated = await client.query(
          "UPDATE compute_nodes SET last_heartbeat_at_ms=$1,updated_at_ms=$1 WHERE id=$2 AND status='approved'",
          [now, node.id],
        );
        if (updated.rowCount !== 1) {
          await client.query("ROLLBACK");
          return error(c, 409, "compute_node_not_approved");
        }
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
          `INSERT INTO compute_node_heartbeats(
             id, node_id, agent_version, available_vram_mb, active_jobs, load_pct, state, observed_at_ms, created_at_ms
           ) VALUES(?,?,?,?,?,?,?,?,?)`,
        ).run(heartbeatId, node.id, agentVersion, availableVramMb, activeJobs, loadPct, heartbeatState, now, now);
        const updated = state.sqlite.prepare(
          "UPDATE compute_nodes SET last_heartbeat_at_ms=?,updated_at_ms=? WHERE id=? AND status='approved'",
        ).run(now, now, node.id);
        if (updated.changes !== 1) throw Object.assign(new Error("compute_node_not_approved"), { code: "not_approved" });
      }).immediate();
    }
  } catch (err: any) {
    if (err?.code === "not_approved") return error(c, 409, "compute_node_not_approved");
    return error(c, 503, "compute_heartbeat_unavailable");
  }

  return c.json({
    ok: true,
    nodeId: node.id,
    serverTimeMs: now,
    heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS,
    jobsEnabled: computeJobsEnabled(),
    executionEnabled: false,
  });
});

const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function jobError(c: any, code: string) {
  const status = code === "not_found" ? 404 : code === "unavailable" ? 503 : code === "invalid_request" ? 400 : 409;
  return error(c, status, `compute_job_${code}`);
}

function readLease(c: any): { leaseToken: string; fencingToken: number } | null {
  const leaseToken = (c.req.header("x-compute-lease-token") || "").trim();
  const fencingToken = Number(c.req.header("x-compute-fencing-token") || "");
  if (!COMPUTE_LEASE_TOKEN_PATTERN.test(leaseToken) || !Number.isInteger(fencingToken) || fencingToken <= 0) return null;
  return { leaseToken, fencingToken };
}

computeWorker.post("/jobs/poll", async (c) => {
  const node = c.get("computeNode");
  const result = await pollComputeJobForNode({ nodeId: node.id, credentialId: c.get("computeCredentialId") });
  if (!result.ok) return jobError(c, result.error);
  if (!result.job) return c.json({ ok: true, job: null, pollAfterMs: 5_000 });
  return c.json({
    ok: true,
    job: result.job,
    leaseToken: result.leaseToken,
    fencingToken: result.fencingToken,
    leaseExpiresAtMs: result.leaseExpiresAtMs,
    pollAfterMs: 5_000,
  });
});

computeWorker.post("/jobs/:id/heartbeat", async (c) => {
  const jobId = c.req.param("id");
  if (!JOB_ID.test(jobId)) return error(c, 400, "invalid_job_id");
  const lease = readLease(c);
  if (!lease) return error(c, 400, "compute_job_lease_required");
  const node = c.get("computeNode");
  const result = await renewComputeJobLease({ nodeId: node.id, jobId, ...lease });
  if (!result.ok) return jobError(c, result.error);
  return c.json({ ok: true, jobId, status: result.status, leaseExpiresAtMs: result.leaseExpiresAtMs });
});

computeWorker.post("/jobs/:id/result", async (c) => {
  const jobId = c.req.param("id");
  if (!JOB_ID.test(jobId)) return error(c, 400, "invalid_job_id");
  const lease = readLease(c);
  if (!lease) return error(c, 400, "compute_job_lease_required");
  const parsed = await readJsonBodySafe(c);
  if (!parsed.ok) return error(c, 400, parsed.error);
  const body = object(parsed.data);
  if (!body) return error(c, 400, "invalid_job_result_payload");
  const result = object(body.result);
  if (!result) return error(c, 400, "invalid_job_result_payload");
  const metrics = body.metrics === undefined || body.metrics === null ? null : object(body.metrics);
  if (body.metrics !== undefined && body.metrics !== null && !metrics) return error(c, 400, "invalid_job_metrics_payload");
  const node = c.get("computeNode");
  const completed = await completeComputeJob({ nodeId: node.id, jobId, ...lease, result, metrics });
  if (!completed.ok) return jobError(c, completed.error);
  return c.json({ ok: true, jobId, status: "succeeded", idempotent: completed.idempotent, completedAtMs: completed.completedAtMs });
});

computeWorker.post("/jobs/:id/fail", async (c) => {
  const jobId = c.req.param("id");
  if (!JOB_ID.test(jobId)) return error(c, 400, "invalid_job_id");
  const lease = readLease(c);
  if (!lease) return error(c, 400, "compute_job_lease_required");
  const parsed = await readJsonBodySafe(c);
  if (!parsed.ok) return error(c, 400, parsed.error);
  const body = object(parsed.data);
  if (!body) return error(c, 400, "invalid_job_failure_payload");
  const errorCode = text(body.errorCode, 1, 64);
  const errorMessage = text(body.errorMessage, 1, 500);
  if (!errorCode || !errorMessage) return error(c, 400, "invalid_job_failure_payload");
  const retryable = body.retryable === true;
  const node = c.get("computeNode");
  const failed = await failComputeJob({ nodeId: node.id, jobId, ...lease, errorCode, errorMessage, retryable });
  if (!failed.ok) return jobError(c, failed.error);
  return c.json({ ok: true, jobId, status: failed.status, retryable: failed.retryable });
});
