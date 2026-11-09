-- AEE additive tables (PostgreSQL). No side effects/training/promotion executed by schema.
CREATE TABLE IF NOT EXISTS aee_core_state (
  id text PRIMARY KEY, mode text NOT NULL DEFAULT 'guarded', status text NOT NULL DEFAULT 'idle',
  version text NOT NULL, policy_profile text NOT NULL, last_decision_at timestamptz, meta_json jsonb,
  created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS aee_engine_runs (
  id text PRIMARY KEY, engine text NOT NULL, action text NOT NULL, status text NOT NULL,
  requested_by text REFERENCES users(id), input_json jsonb, output_json jsonb, error text,
  policy_result text, linked_gpu_bridge_job_id text, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS aee_policy_decisions (
  id text PRIMARY KEY, subject_type text NOT NULL, subject_id text NOT NULL, gate text NOT NULL,
  result text NOT NULL, reason text NOT NULL, immutable boolean NOT NULL DEFAULT true, meta_json jsonb, created_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS aee_events (
  id text PRIMARY KEY, kind text NOT NULL, severity text NOT NULL DEFAULT 'info', actor text,
  entity_type text, entity_id text, payload_json jsonb, created_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS aee_memory_items (
  id text PRIMARY KEY, namespace text NOT NULL, kind text NOT NULL, key text NOT NULL, version integer NOT NULL DEFAULT 1,
  parent_id text, content_hash text NOT NULL, payload_json jsonb NOT NULL, tags_json jsonb, source text,
  created_by text REFERENCES users(id), created_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS aee_memory_lookup_idx ON aee_memory_items(namespace, kind, key, version);
CREATE TABLE IF NOT EXISTS aee_evaluations (id text PRIMARY KEY, subject_type text NOT NULL, subject_id text NOT NULL, suite text NOT NULL, status text NOT NULL, score integer, verdict text NOT NULL, metrics_json jsonb, evidence_json jsonb, created_by text REFERENCES users(id), created_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS aee_research_items (id text PRIMARY KEY, source_type text NOT NULL, title text NOT NULL, uri text, status text NOT NULL, summary text, payload_json jsonb, governance_json jsonb, created_by text REFERENCES users(id), created_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS aee_optimization_proposals (id text PRIMARY KEY, target_type text NOT NULL, target_id text, status text NOT NULL, proposal_json jsonb NOT NULL, risk text NOT NULL, created_by text REFERENCES users(id), created_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS aee_training_proposals (id text PRIMARY KEY, experiment_ref text, gpu_bridge_experiment_id text, gpu_bridge_job_id text, status text NOT NULL, config_json jsonb NOT NULL, approval_state text NOT NULL, created_by text REFERENCES users(id), created_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS aee_evolution_versions (id text PRIMARY KEY, lineage text NOT NULL, version text NOT NULL, parent_version_id text, status text NOT NULL, artifact_hash text, manifest_json jsonb, gates_json jsonb, created_by text REFERENCES users(id), created_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS aee_promotion_requests (id text PRIMARY KEY, version_id text NOT NULL, target_environment text NOT NULL, status text NOT NULL, decision text NOT NULL, reasons_json jsonb, requested_by text REFERENCES users(id), created_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS aee_recovery_records (id text PRIMARY KEY, source_type text NOT NULL, source_id text NOT NULL, status text NOT NULL, diagnosis_json jsonb, action_plan_json jsonb, executed boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL);
