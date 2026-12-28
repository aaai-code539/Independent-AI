CREATE TABLE IF NOT EXISTS agent_runs (
  id uuid PRIMARY KEY,
  owner_github_user_id text NOT NULL,
  task text NOT NULL CHECK (char_length(task) <= 6000),
  repository_owner text,
  repository_name text,
  repository_ref text,
  status text NOT NULL CHECK (status IN ('planning', 'planned', 'failed')),
  summary text CHECK (summary IS NULL OR char_length(summary) <= 1000),
  error_code text CHECK (error_code IS NULL OR char_length(error_code) <= 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (repository_owner IS NULL AND repository_name IS NULL)
    OR
    (repository_owner IS NOT NULL AND repository_name IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS agent_runs_owner_updated_idx
  ON agent_runs (owner_github_user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS agent_run_events (
  id bigserial PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  event_type text NOT NULL CHECK (
    event_type IN ('run_started', 'repository_inspected', 'plan_created', 'run_failed')
  ),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (pg_column_size(payload) <= 8192),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS agent_run_events_run_id_id_idx
  ON agent_run_events (run_id, id);
