-- FEAT-003 / TBI-012: add SDK 1.5.3 failure categories (`rate_limited`, `mcp_server_blocked`)
-- to `ai_run_attempts_failure_category_check`.

-- Up Migration

ALTER TABLE ai_run_attempts
  DROP CONSTRAINT IF EXISTS ai_run_attempts_failure_category_check;

ALTER TABLE ai_run_attempts
  ADD CONSTRAINT ai_run_attempts_failure_category_check
  CHECK (
    failure_category IS NULL
    OR failure_category IN (
      'worker_lost',
      'progress_timeout',
      'queue_ttl',
      'dispatch_ttl',
      'forced_cancel',
      'poison_message',
      'artifact_verification_failed',
      'lease_lost',
      'internal_error',
      'hard_timeout',
      'tool_timeout',
      'worker_start_failed',
      'validation_failed',
      'rate_limited',
      'mcp_server_blocked'
    )
  );

-- Down Migration

ALTER TABLE ai_run_attempts
  DROP CONSTRAINT IF EXISTS ai_run_attempts_failure_category_check;

ALTER TABLE ai_run_attempts
  ADD CONSTRAINT ai_run_attempts_failure_category_check
  CHECK (
    failure_category IS NULL
    OR failure_category IN (
      'worker_lost',
      'progress_timeout',
      'queue_ttl',
      'dispatch_ttl',
      'forced_cancel',
      'poison_message',
      'artifact_verification_failed',
      'lease_lost',
      'internal_error',
      'hard_timeout',
      'tool_timeout',
      'worker_start_failed',
      'validation_failed'
    )
  );
