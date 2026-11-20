ALTER TABLE aee_worker_event_receipts
  DROP CONSTRAINT IF EXISTS aee_worker_event_receipts_team_check;

ALTER TABLE aee_worker_event_receipts
  ADD CONSTRAINT aee_worker_event_receipts_team_check
  CHECK (team IN (
    'coordination_central_intelligence',
    'memory_knowledge',
    'research',
    'autonomous_learning',
    'model_training',
    'experimentation',
    'evaluation',
    'evolution_optimization',
    'cybersecurity',
    'recovery_audit',
    'core_governance',
    'security',
    'software_engineering',
    'reasoning',
    'research_evaluation',
    'training_operations'
  ));
