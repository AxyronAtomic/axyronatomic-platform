import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod/v3";
import { requireAuth, hasPermission, type Authed } from "../middleware/auth.ts";
import { readJsonBodySafe } from "../lib/safe-json.ts";
import { isPg, pg, tx } from "../lib/db.ts";
import { state } from "../lib/state.ts";

export const railwayCloud = new Hono<Authed>();
railwayCloud.use("*", requireAuth);

const GRAPHQL_URL = "https://backboard.railway.com/graphql/v2";
const MAX_RESPONSE_BYTES = 2_000_000;
const TIMEOUT_MS = 12_000;

type RailwayEnvelope = { data?: Record<string, any>; errors?: unknown[] };

async function railwayQuery(query: string, variables: Record<string, unknown> = {}): Promise<Record<string, any>> {
  const token = process.env.RAILWAY_PROJECT_TOKEN?.trim();
  if (!token) throw new Error("railway-credential-not-configured");

  let response: Response;
  try {
    response = await fetch(GRAPHQL_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        "Project-Access-Token": token,
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "error",
    });
  } catch {
    throw new Error("railway-network-unavailable");
  }

  if (response.status === 401 || response.status === 403) throw new Error("railway-authentication-or-scope-denied");
  if (response.status === 429) throw new Error("railway-rate-limited");
  if (!response.ok) throw new Error(`railway-http-error-${response.status}`);

  const reader = response.body?.getReader();
  if (!reader) throw new Error("railway-empty-response");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error("railway-response-too-large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  let payload: RailwayEnvelope;
  try {
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    payload = JSON.parse(new TextDecoder().decode(bytes)) as RailwayEnvelope;
  } catch {
    throw new Error("railway-invalid-json-response");
  }
  if (Array.isArray(payload.errors) && payload.errors.length) {
    const codes = payload.errors.slice(0, 3).map((entry: any) =>
      typeof entry?.extensions?.code === "string" ? entry.extensions.code.slice(0, 80) : "graphql-query-failed"
    );
    throw new Error(codes.join(";"));
  }
  if (!payload.data || typeof payload.data !== "object") throw new Error("railway-empty-data");
  return payload.data;
}

const querySchema = z.object({
  action: z.enum(["list", "describe", "status"]),
  project_id: z.string().min(1).max(128).optional(),
  environment_id: z.string().min(1).max(128).optional(),
  service_id: z.string().min(1).max(128).optional(),
  limit: z.number().int().min(1).max(25).default(10),
  installation_id: z.string().uuid().optional(),
  agent_id: z.string().min(1).max(128).optional(),
  skill_id: z.string().min(1).max(128).optional(),
  resource: z.string().min(1).max(512).optional(),
}).strict();


function capabilityResourceMatches(granted: string, requested: string): boolean {
  if (granted === requested) return true;
  if (granted.endsWith(":*") && (granted.match(/:/g) || []).length >= 2 && (granted.match(/\*/g) || []).length === 1) {
    const prefix = granted.slice(0, -1);
    return requested.length > prefix.length && requested.startsWith(prefix);
  }
  return false;
}

function parseCapabilityLimits(value: unknown): Record<string, unknown> | null {
  let limits = value;
  if (typeof limits === "string") {
    try { limits = JSON.parse(limits); } catch { return null; }
  }
  if (limits === null || typeof limits !== "object" || Array.isArray(limits)) return null;
  return limits as Record<string, unknown>;
}

async function consumeCoreCloudManagerGrant(userId: string, input: z.infer<typeof querySchema>): Promise<boolean> {
  const { installation_id, agent_id, skill_id, resource, project_id } = input;
  if (!installation_id || !agent_id || !skill_id || !resource || !project_id) return false;
  if (resource !== `railway:project:${project_id}`) return false;
  const allowedSkills = new Set([
    "skill.cloud_infrastructure.infrastructure_provisioning",
    "skill.cloud_infrastructure.cloud_resource_management",
    "skill.cloud_infrastructure.infrastructure_cost_analysis",
    "skill.cloud_infrastructure.high_availability_design",
    "skill.cloud_infrastructure.infrastructure_security",
  ]);
  if (agent_id !== "agent.cloud_infrastructure_agent" || !allowedSkills.has(skill_id)) return false;

  if (isPg()) {
    return tx(async (cx) => {
      const installation = await cx.query(
        "SELECT id FROM core_installations WHERE id=$1 AND user_id=$2 AND status='active' LIMIT 1",
        [installation_id, userId],
      );
      if (!installation.rowCount) return false;
      const result = await cx.query(
        `SELECT id,resource,limits_json FROM core_capability_grants
         WHERE user_id=$1 AND installation_id=$2 AND agent_id=$3 AND skill_id=$4
           AND tool_id='cloud_manager' AND action='tool.execute'
           AND risk_level='read_only' AND approval_required=false
           AND revoked_at IS NULL AND expires_at > now()
         ORDER BY created_at DESC
         FOR UPDATE`,
        [userId, installation_id, agent_id, skill_id],
      );
      for (const grant of result.rows) {
        if (typeof grant.resource !== "string" || !capabilityResourceMatches(grant.resource, resource)) continue;
        const limits = parseCapabilityLimits(grant.limits_json);
        if (!limits) continue;
        if (Object.prototype.hasOwnProperty.call(limits, "max_calls")) {
          const maxCalls = limits.max_calls;
          if (!Number.isInteger(maxCalls) || typeof maxCalls !== "number" || maxCalls < 1) continue;
          const used = await cx.query(
            "SELECT count(*)::int AS used FROM core_capability_events WHERE grant_id=$1 AND event_type='consumed'",
            [grant.id],
          );
          if (Number(used.rows[0]?.used ?? 0) >= maxCalls) continue;
        }
        await cx.query(
          `INSERT INTO core_capability_events(id,grant_id,user_id,installation_id,actor_user_id,event_type,meta_json,created_at)
           VALUES($1,$2,$3,$4,$5,'consumed',$6::jsonb,$7)`,
          [randomUUID(), grant.id, userId, installation_id, userId,
           JSON.stringify({ toolId: "cloud_manager", action: "tool.execute", resource, projectId: project_id }), new Date()],
        );
        return true;
      }
      return false;
    });
  }

  return state.sqlite.transaction(() => {
    const installation = state.sqlite.prepare(
      "SELECT id FROM core_installations WHERE id=? AND user_id=? AND status='active' LIMIT 1",
    ).get(installation_id, userId);
    if (!installation) return false;
    const rows = state.sqlite.prepare(
      `SELECT id,resource,limits_json FROM core_capability_grants
       WHERE user_id=? AND installation_id=? AND agent_id=? AND skill_id=?
         AND tool_id='cloud_manager' AND action='tool.execute'
         AND risk_level='read_only' AND approval_required=0
         AND revoked_at IS NULL AND expires_at > ?
       ORDER BY created_at DESC`,
    ).all(userId, installation_id, agent_id, skill_id, Date.now()) as Array<{ id: string; resource: string; limits_json: unknown }>;
    for (const grant of rows) {
      if (typeof grant.resource !== "string" || !capabilityResourceMatches(grant.resource, resource)) continue;
      const limits = parseCapabilityLimits(grant.limits_json);
      if (!limits) continue;
      if (Object.prototype.hasOwnProperty.call(limits, "max_calls")) {
        const maxCalls = limits.max_calls;
        if (!Number.isInteger(maxCalls) || typeof maxCalls !== "number" || maxCalls < 1) continue;
        const used = state.sqlite.prepare(
          "SELECT count(*) AS used FROM core_capability_events WHERE grant_id=? AND event_type='consumed'",
        ).get(grant.id) as { used: number };
        if (Number(used?.used ?? 0) >= maxCalls) continue;
      }
      state.sqlite.prepare(
        `INSERT INTO core_capability_events(id,grant_id,user_id,installation_id,actor_user_id,event_type,meta_json,created_at)
         VALUES(?,?,?,?,?,'consumed',?,?)`,
      ).run(
        randomUUID(), grant.id, userId, installation_id, userId,
        JSON.stringify({ toolId: "cloud_manager", action: "tool.execute", resource, projectId: project_id }),
        Date.now(),
      );
      return true;
    }
    return false;
  }).immediate();
}

railwayCloud.post("/railway/query", async (c) => {
  const body = await readJsonBodySafe(c);
  if (!body.ok) return c.json({ ok: false, error: "invalid_input" }, 400);
  const parsed = querySchema.safeParse(body.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);

  const requested = parsed.data;
  const user = c.get("user");
  if (!hasPermission(String(user.role), "admin:read")) {
    let authorized = false;
    try { authorized = await consumeCoreCloudManagerGrant(user.id, requested); } catch {
      return c.json({ ok: false, error: "core_capability_store_unavailable" }, 503);
    }
    if (!authorized) return c.json({ ok: false, error: "cloud_manager_capability_denied" }, 403);
  }

  try {
    const scopeData = await railwayQuery("query { projectToken { projectId environmentId } }");
    const tokenScope = scopeData.projectToken;
    const scopedProjectId = tokenScope?.projectId;
    const scopedEnvironmentId = tokenScope?.environmentId;
    if (typeof scopedProjectId !== "string" || !scopedProjectId) {
      return c.json({ ok: false, error: "railway_project_scope_unavailable" }, 503);
    }

    if (requested.project_id && requested.project_id !== scopedProjectId) {
      return c.json({ ok: false, error: "project_outside_credential_scope" }, 403);
    }
    if (requested.environment_id && scopedEnvironmentId && requested.environment_id !== scopedEnvironmentId) {
      return c.json({ ok: false, error: "environment_outside_credential_scope" }, 403);
    }

    const projectId = scopedProjectId;
    const environmentId = requested.environment_id || scopedEnvironmentId || undefined;

    if (requested.action === "list" || requested.action === "describe") {
      const data = await railwayQuery(
        "query project($id: String!) { project(id: $id) { id name description services { edges { node { id name icon } } } environments { edges { node { id name } } } } }",
        { id: projectId },
      );
      const project = data.project;
      if (!project || typeof project !== "object") {
        return c.json({ ok: false, error: "railway-project-not-found-or-not-authorized" }, 404);
      }
      const services = (project.services?.edges || []).map((edge: any) => edge?.node).filter(Boolean);
      const environments = (project.environments?.edges || []).map((edge: any) => edge?.node).filter(Boolean);
      return c.json({
        ok: true,
        provider: "railway",
        action: requested.action,
        scope: { projectId, environmentId: scopedEnvironmentId || null },
        project: requested.action === "list"
          ? { id: project.id, name: project.name }
          : { id: project.id, name: project.name, description: project.description ?? null },
        services,
        environments,
        readOnly: true,
      });
    }

    const input: Record<string, string> = { projectId };
    if (environmentId) input.environmentId = environmentId;
    if (requested.service_id) input.serviceId = requested.service_id;
    const data = await railwayQuery(
      "query deployments($input: DeploymentListInput!, $first: Int) { deployments(input: $input, first: $first) { edges { node { id status createdAt } } } }",
      { input, first: requested.limit },
    );
    const edges = data.deployments?.edges || [];
    return c.json({
      ok: true,
      provider: "railway",
      action: "status",
      scope: { projectId, environmentId: environmentId || null },
      serviceId: requested.service_id || null,
      deployments: edges.map((edge: any) => edge?.node).filter(Boolean),
      readOnly: true,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "railway-request-failed";
    const status = reason === "railway-credential-not-configured" ? 503
      : reason.includes("authentication") || reason.includes("scope-denied") ? 502
      : 502;
    return c.json({ ok: false, error: reason.slice(0, 120) }, status);
  }
});
