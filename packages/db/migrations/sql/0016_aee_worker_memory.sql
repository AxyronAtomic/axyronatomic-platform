CREATE TABLE IF NOT EXISTS aee_worker_memory (
  id text PRIMARY KEY,
  team text NOT NULL CHECK (team IN ('core_governance','security','software_engineering','reasoning','research_evaluation','training_operations')),
  owner_worker_id text NOT NULL REFERENCES aee_workers(id) ON DELETE RESTRICT,
  namespace text NOT NULL,
  memory_key text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  parent_id text REFERENCES aee_worker_memory(id) ON DELETE RESTRICT,
  content_json jsonb NOT NULL,
  content_hash text NOT NULL CHECK (content_hash ~ '^[a-f0-9]{64}$'),
  created_at_ms bigint NOT NULL,
  UNIQUE(team, namespace, memory_key, version),
  CHECK (namespace LIKE team || '/%')
);
CREATE INDEX IF NOT EXISTS aee_worker_memory_lookup_idx
  ON aee_worker_memory(team, namespace, memory_key, version DESC);
