-- AEE PostgreSQL persistence integrity: unique memory versions and paging indexes.
CREATE UNIQUE INDEX IF NOT EXISTS aee_memory_version_uniq
  ON aee_memory_items(namespace, kind, key, version);
CREATE INDEX IF NOT EXISTS aee_engine_runs_paging_idx
  ON aee_engine_runs(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS aee_events_paging_idx
  ON aee_events(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS aee_policy_decisions_paging_idx
  ON aee_policy_decisions(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS aee_research_items_paging_idx
  ON aee_research_items(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS aee_evaluations_paging_idx
  ON aee_evaluations(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS aee_evolution_versions_paging_idx
  ON aee_evolution_versions(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS aee_promotion_requests_paging_idx
  ON aee_promotion_requests(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS aee_recovery_records_paging_idx
  ON aee_recovery_records(created_at DESC, id DESC);
