import { sql } from "drizzle-orm";
import { integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  displayName: text("display_name"),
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
  sessionType: text("session_type").notNull().default("user"),
  coreInstallationId: text("core_installation_id"),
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
  description: text("description"),
  priceCents: integer("price_cents").notNull(),
  currency: text("currency").notNull().default("USD"),
  interval: text("interval", { enum: ["month", "year"] }).notNull().default("month"),
  includedCredits: integer("included_credits").notNull().default(0),
  // `active` means "published/visible" in the public catalog. It no longer
  // implies the plan can be sold; `contractable` is the separate sell gate.
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  contractable: integer("contractable", { mode: "boolean" }).notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
  productKey: text("product_key"),
  featuresJson: text("features_json"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

export const planOffers = sqliteTable("plan_offers", {
  id: text("id").primaryKey(),
  planId: text("plan_id").notNull().references(() => plans.id),
  label: text("label").notNull(),
  promoPriceCents: integer("promo_price_cents").notNull(),
  originalPriceCents: integer("original_price_cents").notNull(),
  discountType: text("discount_type", { enum: ["percent", "fixed"] }).notNull().default("fixed"),
  discountValue: integer("discount_value").notNull().default(0),
  startsAt: integer("starts_at", { mode: "timestamp_ms" }).notNull(),
  endsAt: integer("ends_at", { mode: "timestamp_ms" }).notNull(),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  code: text("code"),
  maxRedemptions: integer("max_redemptions"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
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
  type: text("type", { enum: ["grant_subscription", "grant_purchase", "reserve", "consume", "release", "refund", "adjust_admin", "purchase_plan"] }).notNull(),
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
  status: text("status", { enum: ["pending", "paid", "failed", "canceled", "expired"] }).notNull(),
  provider: text("provider").notNull().default("qvapay"),
  providerInvoiceId: text("provider_invoice_id"),
  providerStatus: text("provider_status"),
  webhookEventId: text("webhook_event_id"),
  idempotencyKey: text("idempotency_key").unique(),
  metaJson: text("meta_json"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  paidAt: integer("paid_at", { mode: "timestamp_ms" }),
}, (t) => ({
  providerInvoiceUnique: uniqueIndex("invoices_provider_invoice_unique").on(t.providerInvoiceId).where(sql`${t.providerInvoiceId} is not null`),
}));

export const invoiceFinancialCases = sqliteTable("invoice_financial_cases", {
  invoiceId: text("invoice_id").primaryKey().references(() => invoices.id, { onDelete: "restrict" }),
  caseType: text("case_type", { enum: ["refund", "chargeback"] }).notNull(),
  status: text("status", { enum: ["approved", "pending_credit_review", "recorded_externally", "chargeback_open", "chargeback_lost", "chargeback_won", "rejected"] }).notNull(),
  externalReference: text("external_reference").notNull(),
  reason: text("reason").notNull(),
  evidenceReference: text("evidence_reference"),
  supportTicketId: text("support_ticket_id"),
  createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
  updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
  ledgerId: text("ledger_id"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const invoiceFinancialCaseEvents = sqliteTable("invoice_financial_case_events", {
  id: text("id").primaryKey(),
  invoiceId: text("invoice_id").notNull().references(() => invoiceFinancialCases.invoiceId, { onDelete: "restrict" }),
  eventType: text("event_type", { enum: ["opened", "evidence_updated", "chargeback_won", "chargeback_lost", "credit_review_completed"] }).notNull(),
  externalReference: text("external_reference").notNull(),
  reason: text("reason").notNull(),
  evidenceReference: text("evidence_reference"),
  actorId: text("actor_id").references(() => users.id, { onDelete: "set null" }),
  metadataJson: text("metadata_json"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

export const subscriptionPeriodRevocations = sqliteTable("subscription_period_revocations", {
  invoiceId: text("invoice_id").primaryKey().references(() => invoices.id, { onDelete: "restrict" }),
  subscriptionId: text("subscription_id").notNull().references(() => subscriptions.id, { onDelete: "restrict" }),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  periodStart: integer("period_start", { mode: "timestamp_ms" }).notNull(),
  periodEnd: integer("period_end", { mode: "timestamp_ms" }).notNull(),
  reason: text("reason").notNull(),
  externalRefundReference: text("external_refund_reference").notNull(),
  revokedBy: text("revoked_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

export const gpuJobs = sqliteTable("gpu_jobs", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  status: text("status", { enum: ["reserved", "queued", "running", "succeeded", "failed", "canceled"] }).notNull(),
  provider: text("provider"),
  providerJobId: text("provider_job_id"),
  workerSessionId: text("worker_session_id").references(() => workerSessions.id),
  workerAttempts: integer("worker_attempts").notNull().default(0),
  workerClaimToken: text("worker_claim_token"),
  idempotencyKey: text("idempotency_key"),
  requestHash: text("request_hash"),
  estimatedCostCredits: integer("estimated_cost_credits").notNull(),
  reservedCredits: integer("reserved_credits").notNull(),
  consumedCredits: integer("consumed_credits"),
  requestJson: text("request_json").notNull(),
  resultJson: text("result_json"),
  error: text("error"),
  lastProviderStatus: text("last_provider_status"),
  queuedAt: integer("queued_at", { mode: "timestamp_ms" }),
  runningAt: integer("running_at", { mode: "timestamp_ms" }),
  settledAt: integer("settled_at", { mode: "timestamp_ms" }),
  canceledAt: integer("canceled_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
}, (t) => ({
  chatIdempotency: uniqueIndex("gpu_jobs_user_idempotency_unique")
    .on(t.userId, t.idempotencyKey)
    .where(sql`${t.idempotencyKey} is not null`),
}));

export const conversations = sqliteTable("conversations", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  title: text("title").notNull(),
  idempotencyKey: text("idempotency_key"),
  requestHash: text("request_hash"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
}, (t) => ({
  chatCreateIdempotency: uniqueIndex("conversations_user_idempotency_unique")
    .on(t.userId, t.idempotencyKey)
    .where(sql`${t.idempotencyKey} is not null`),
}));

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
  provider: text("provider", { enum: ["gpu.ai", "onlinegpu", "colab", "kaggle", "runpod_training", "local", "other"] }).notNull(),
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
  status: text("status", { enum: ["processing", "completed", "failed"] }).notNull().default("processing"),
  ownerToken: text("owner_token"),
  leaseExpiresAt: integer("lease_expires_at", { mode: "timestamp_ms" }),
  recordExpiresAt: integer("record_expires_at", { mode: "timestamp_ms" }),
  lastError: text("last_error"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }), // legacy alias for record retention
}, (t)=>({
  reqUniq: uniqueIndex("protocol_idem_req_uniq").on(t.workerSessionId, t.requestId),
  nonceUniq: uniqueIndex("protocol_idem_nonce_uniq").on(t.workerSessionId, t.nonce),
}));
export const protocolReplayNonces = sqliteTable("protocol_replay_nonces", {
  id: text("id").primaryKey(),
  workerSessionId: text("worker_session_id").notNull().references(() => workerSessions.id),
  nonce: text("nonce").notNull(),
  requestId: text("request_id").notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
}, (t) => ({
  workerNonceUniq: uniqueIndex("protocol_replay_nonce_uniq").on(t.workerSessionId, t.nonce),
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

// AEE phases 3-12 additive entities (local/dev; no real side effects/promotion/training/deploy)
export const aeeEvaluations = sqliteTable("aee_evaluations", {
  id: text("id").primaryKey(), subjectType: text("subject_type").notNull(), subjectId: text("subject_id").notNull(),
  suite: text("suite").notNull(), status: text("status").notNull(), score: integer("score"), verdict: text("verdict").notNull(),
  metricsJson: text("metrics_json"), evidenceJson: text("evidence_json"), createdBy: text("created_by").references(() => users.id), createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});
export const aeeResearchItems = sqliteTable("aee_research_items", {
  id: text("id").primaryKey(), sourceType: text("source_type").notNull(), title: text("title").notNull(), uri: text("uri"),
  status: text("status").notNull(), summary: text("summary"), payloadJson: text("payload_json"), governanceJson: text("governance_json"), createdBy: text("created_by").references(() => users.id), createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});
export const aeeOptimizationProposals = sqliteTable("aee_optimization_proposals", {
  id: text("id").primaryKey(), targetType: text("target_type").notNull(), targetId: text("target_id"),
  status: text("status").notNull(), proposalJson: text("proposal_json").notNull(), risk: text("risk").notNull(), createdBy: text("created_by").references(() => users.id), createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});
export const aeeTrainingProposals = sqliteTable("aee_training_proposals", {
  id: text("id").primaryKey(), experimentRef: text("experiment_ref"), gpuBridgeExperimentId: text("gpu_bridge_experiment_id"), gpuBridgeJobId: text("gpu_bridge_job_id"),
  status: text("status").notNull(), configJson: text("config_json").notNull(), approvalState: text("approval_state").notNull(), createdBy: text("created_by").references(() => users.id), createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});
export const aeeEvolutionVersions = sqliteTable("aee_evolution_versions", {
  id: text("id").primaryKey(), lineage: text("lineage").notNull(), version: text("version").notNull(), parentVersionId: text("parent_version_id"),
  status: text("status").notNull(), artifactHash: text("artifact_hash"), manifestJson: text("manifest_json"), gatesJson: text("gates_json"), createdBy: text("created_by").references(() => users.id), createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});
export const aeePromotionRequests = sqliteTable("aee_promotion_requests", {
  id: text("id").primaryKey(), versionId: text("version_id").notNull(), targetEnvironment: text("target_environment").notNull(), status: text("status").notNull(),
  decision: text("decision").notNull(), reasonsJson: text("reasons_json"), requestedBy: text("requested_by").references(() => users.id), createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});
export const aeeRecoveryRecords = sqliteTable("aee_recovery_records", {
  id: text("id").primaryKey(), sourceType: text("source_type").notNull(), sourceId: text("source_id").notNull(), status: text("status").notNull(),
  diagnosisJson: text("diagnosis_json"), actionPlanJson: text("action_plan_json"), executed: integer("executed", { mode: "boolean" }).notNull().default(false), createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

export const aeeWorkers = sqliteTable("aee_workers", {
  id: text("id").primaryKey(),
  team: text("team").notNull(),
  definitionJson: text("definition_json").notNull(),
  status: text("status", { enum: ["registered", "enabled", "suspended", "retired"] }).notNull(),
  createdAt: integer("created_at_ms").notNull(),
  updatedAt: integer("updated_at_ms").notNull(),
});

export const aeeWorkerTasks = sqliteTable("aee_worker_tasks", {
  id: text("id").primaryKey(),
  taskType: text("task_type").notNull(),
  team: text("team"),
  status: text("status", { enum: ["queued", "leased", "completed", "dead_letter"] }).notNull(),
  taskJson: text("task_json").notNull(),
  attempts: integer("attempts").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull(),
  availableAtMs: integer("available_at_ms").notNull().default(0),
  workerId: text("worker_id").references(() => aeeWorkers.id),
  assignedAtMs: integer("assigned_at_ms"),
  leaseExpiresAtMs: integer("lease_expires_at_ms"),
  fencingToken: integer("fencing_token"),
  resultJson: text("result_json"),
  lastError: text("last_error"),
  createdAtMs: integer("created_at_ms").notNull(),
  updatedAtMs: integer("updated_at_ms").notNull(),
});

export const aeeWorkerTaskEvents = sqliteTable("aee_worker_task_events", {
  id: text("id").primaryKey(),
  taskId: text("task_id").notNull(),
  action: text("action").notNull(),
  actorUserId: text("actor_user_id"),
  reason: text("reason").notNull(),
  metaJson: text("meta_json"),
  createdAtMs: integer("created_at_ms").notNull(),
});

export const aeeWorkerRuntimeSequence = sqliteTable("aee_worker_runtime_sequence", {
  id: text("id").primaryKey(),
  fencingToken: integer("fencing_token").notNull().default(0),
});
