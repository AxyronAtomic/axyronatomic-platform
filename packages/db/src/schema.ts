import { sql } from "drizzle-orm";
import { integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  role: text("role", { enum: ["user", "admin"] }).notNull().default("user"),
  status: text("status", { enum: ["active", "suspended", "blocked"] }).notNull().default("active"),
  emailVerifiedAt: integer("email_verified_at", { mode: "timestamp_ms" }),
  termsAcceptedAt: integer("terms_accepted_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
});

export const authTokens = sqliteTable("auth_tokens", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  kind: text("kind", { enum: ["email_verify", "password_reset"] }).notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  usedAt: integer("used_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

export const loginAttempts = sqliteTable("login_attempts", {
  id: text("id").primaryKey(),
  email: text("email").notNull(),
  ip: text("ip").notNull(),
  ok: integer("ok", { mode: "boolean" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

export const plans = sqliteTable("plans", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  priceCents: integer("price_cents").notNull(),
  currency: text("currency").notNull().default("USD"),
  interval: text("interval", { enum: ["month"] }).notNull().default("month"),
  includedCredits: integer("included_credits").notNull().default(0),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

export const subscriptions = sqliteTable("subscriptions", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  planId: text("plan_id").notNull().references(() => plans.id),
  status: text("status", { enum: ["active", "past_due", "canceled", "expired"] }).notNull(),
  currentPeriodEnd: integer("current_period_end", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

export const creditLedger = sqliteTable("credit_ledger", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  type: text("type", { enum: ["grant_subscription", "grant_purchase", "reserve", "consume", "release", "refund", "adjust_admin"] }).notNull(),
  source: text("source", { enum: ["subscription", "purchase", "admin", "system"] }).notNull(),
  amount: integer("amount").notNull(),
  balanceAfter: integer("balance_after"),
  refType: text("ref_type"),
  refId: text("ref_id"),
  idempotencyKey: text("idempotency_key"),
  metaJson: text("meta_json"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
}, (t) => ({
  idem: uniqueIndex("credit_ledger_idem").on(t.idempotencyKey).where(sql`${t.idempotencyKey} is not null`),
}));

export const invoices = sqliteTable("invoices", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  kind: text("kind", { enum: ["subscription", "credits"] }).notNull(),
  amountCents: integer("amount_cents").notNull(),
  currency: text("currency").notNull().default("USD"),
  status: text("status", { enum: ["pending", "paid", "failed", "canceled"] }).notNull(),
  provider: text("provider").notNull().default("qvapay"),
  providerInvoiceId: text("provider_invoice_id"),
  idempotencyKey: text("idempotency_key").unique(),
  metaJson: text("meta_json"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  paidAt: integer("paid_at", { mode: "timestamp_ms" }),
});

export const gpuJobs = sqliteTable("gpu_jobs", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  status: text("status", { enum: ["reserved", "queued", "running", "succeeded", "failed", "canceled"] }).notNull(),
  provider: text("provider"),
  estimatedCostCredits: integer("estimated_cost_credits").notNull(),
  reservedCredits: integer("reserved_credits").notNull(),
  consumedCredits: integer("consumed_credits"),
  requestJson: text("request_json").notNull(),
  resultJson: text("result_json"),
  error: text("error"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const conversations = sqliteTable("conversations", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  title: text("title").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

export const messages = sqliteTable("messages", {
  id: text("id").primaryKey(),
  conversationId: text("conversation_id").notNull().references(() => conversations.id),
  role: text("role", { enum: ["user", "assistant", "system"] }).notNull(),
  content: text("content").notNull(),
  gpuJobId: text("gpu_job_id"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

export const auditLog = sqliteTable("audit_log", {
  id: text("id").primaryKey(),
  actorUserId: text("actor_user_id"),
  action: text("action").notNull(),
  targetType: text("target_type"),
  targetId: text("target_id"),
  metaJson: text("meta_json"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

export const workerSessions = sqliteTable("worker_sessions", {
  id: text("id").primaryKey(),
  provider: text("provider", { enum: ["colab", "kaggle", "runpod_training", "local", "other"] }).notNull(),
  label: text("label").notNull(),
  status: text("status", { enum: ["pending", "registered", "active", "stale", "disconnected", "revoked"] }).notNull().default("pending"),
  readiness: text("readiness", { enum: ["simulated", "prepared", "connected", "validated_real_session"] }).notNull().default("simulated"),
  tokenHash: text("token_hash"),
  tokenExpiresAt: integer("token_expires_at", { mode: "timestamp_ms" }),
  tokenRevokedAt: integer("token_revoked_at", { mode: "timestamp_ms" }),
  tokenRotatedAt: integer("token_rotated_at", { mode: "timestamp_ms" }),
  authMode: text("auth_mode").default("worker_token_v1"),
  hardwareJson: text("hardware_json"),
  capabilitiesJson: text("capabilities_json"),
  lastHeartbeatAt: integer("last_heartbeat_at", { mode: "timestamp_ms" }),
  lastMetricsJson: text("last_metrics_json"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const jobAuthorizations = sqliteTable("job_authorizations", {
  id: text("id").primaryKey(),
  jobId: text("job_id").notNull().references(() => trainingJobs.id),
  workerSessionId: text("worker_session_id").notNull().references(() => workerSessions.id),
  actionsJson: text("actions_json").notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

export const protocolIdempotency = sqliteTable("protocol_idempotency", {
  id: text("id").primaryKey(),
  workerSessionId: text("worker_session_id").notNull().references(() => workerSessions.id),
  requestId: text("request_id").notNull(),
  nonce: text("nonce").notNull(),
  messageType: text("message_type").notNull(),
  payloadHash: text("payload_hash").notNull(),
  responseStatus: integer("response_status").notNull(),
  responseJson: text("response_json").notNull(),
  status: text("status", { enum: ["processing", "completed"] }).notNull().default("completed"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
}, (t)=>({
  reqUniq: uniqueIndex("protocol_idem_req_uniq").on(t.workerSessionId, t.requestId),
  nonceUniq: uniqueIndex("protocol_idem_nonce_uniq").on(t.workerSessionId, t.nonce),
}));
// Legacy table name kept for migration compatibility; prefer protocolIdempotency.
export const protocolNonces = protocolIdempotency;

export const trainingExperiments = sqliteTable("training_experiments", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  status: text("status", { enum: ["draft", "active", "completed", "failed"] }).notNull().default("draft"),
  modelConfigJson: text("model_config_json").notNull(),
  notes: text("notes"),
  createdBy: text("created_by").references(() => users.id),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const trainingJobs = sqliteTable("training_jobs", {
  id: text("id").primaryKey(),
  experimentId: text("experiment_id").notNull().references(() => trainingExperiments.id),
  workerSessionId: text("worker_session_id").references(() => workerSessions.id),
  status: text("status", { enum: ["draft", "queued", "assigned", "running", "checkpointing", "paused", "completed", "failed", "canceled", "recoverable"] }).notNull(),
  configJson: text("config_json").notNull(),
  metricsJson: text("metrics_json"),
  lastCheckpointId: text("last_checkpoint_id"),
  error: text("error"),
  createdBy: text("created_by").references(() => users.id),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const trainingCheckpoints = sqliteTable("training_checkpoints", {
  id: text("id").primaryKey(),
  jobId: text("job_id").notNull().references(() => trainingJobs.id),
  step: integer("step"),
  uri: text("uri"),
  sha256: text("sha256"),
  bytes: integer("bytes"),
  verified: integer("verified", { mode: "boolean" }).notNull().default(false),
  transferred: integer("transferred", { mode: "boolean" }).notNull().default(false),
  metaJson: text("meta_json"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

// AXYRON AUTONOMOUS EVOLUTION ENGINE (AEE) — additive, local/dev first; no real side effects.
export const aeeCoreState = sqliteTable("aee_core_state", {
  id: text("id").primaryKey(),
  mode: text("mode", { enum: ["disabled", "advisory", "guarded"] }).notNull().default("guarded"),
  status: text("status", { enum: ["idle", "coordinating", "blocked", "degraded"] }).notNull().default("idle"),
  version: text("version").notNull(),
  policyProfile: text("policy_profile").notNull(),
  lastDecisionAt: integer("last_decision_at", { mode: "timestamp_ms" }),
  metaJson: text("meta_json"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const aeeEngineRuns = sqliteTable("aee_engine_runs", {
  id: text("id").primaryKey(),
  engine: text("engine").notNull(),
  action: text("action").notNull(),
  status: text("status", { enum: ["planned","blocked","approval_required","simulated_local","completed_local","failed"] }).notNull(),
  requestedBy: text("requested_by").references(() => users.id),
  inputJson: text("input_json"),
  outputJson: text("output_json"),
  error: text("error"),
  policyResult: text("policy_result"),
  linkedGpuBridgeJobId: text("linked_gpu_bridge_job_id"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const aeePolicyDecisions = sqliteTable("aee_policy_decisions", {
  id: text("id").primaryKey(),
  subjectType: text("subject_type").notNull(),
  subjectId: text("subject_id").notNull(),
  gate: text("gate").notNull(),
  result: text("result").notNull(),
  reason: text("reason").notNull(),
  immutable: integer("immutable", { mode: "boolean" }).notNull().default(true),
  metaJson: text("meta_json"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

export const aeeEvents = sqliteTable("aee_events", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(),
  severity: text("severity", { enum: ["info", "warn", "error"] }).notNull().default("info"),
  actor: text("actor"),
  entityType: text("entity_type"),
  entityId: text("entity_id"),
  payloadJson: text("payload_json"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

export const aeeMemoryItems = sqliteTable("aee_memory_items", {
  id: text("id").primaryKey(),
  namespace: text("namespace").notNull(),
  kind: text("kind").notNull(),
  key: text("key").notNull(),
  version: integer("version").notNull().default(1),
  parentId: text("parent_id"),
  contentHash: text("content_hash").notNull(),
  payloadJson: text("payload_json").notNull(),
  tagsJson: text("tags_json"),
  source: text("source"),
  createdBy: text("created_by").references(() => users.id),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});
