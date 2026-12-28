import { Pool } from "pg";
import { env } from "../config/env.js";

export type AgentHistoryStatus = "planning" | "planned" | "failed";
export type AgentHistoryEventType =
  | "run_started"
  | "repository_inspected"
  | "plan_created"
  | "run_failed";

export type AgentHistoryRepository = {
  owner: string;
  repo: string;
  ref: string;
};

export type AgentHistoryRun = {
  id: string;
  task: string;
  repository: AgentHistoryRepository | null;
  status: AgentHistoryStatus;
  summary: string | null;
  errorCode: string | null;
  createdAt: string;
  updatedAt: string;
};

export type AgentHistoryEvent = {
  id: string;
  type: AgentHistoryEventType;
  payload: Record<string, unknown>;
  createdAt: string;
};

type RunRow = {
  id: string;
  task: string;
  repository_owner: string | null;
  repository_name: string | null;
  repository_ref: string | null;
  status: AgentHistoryStatus;
  summary: string | null;
  error_code: string | null;
  created_at: Date;
  updated_at: Date;
};

type EventRow = {
  id: string;
  event_type: AgentHistoryEventType;
  payload: Record<string, unknown>;
  created_at: Date;
};

let pool: Pool | null = null;

function getPool(): Pool | null {
  if (!env.DATABASE_URL) return null;

  if (!pool) {
    pool = new Pool({
      connectionString: env.DATABASE_URL,
      max: env.DATABASE_POOL_MAX,
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 30000,
      statement_timeout: 8000,
      query_timeout: 10000,
    });
  }

  return pool;
}

function mapRun(row: RunRow): AgentHistoryRun {
  const repository = row.repository_owner && row.repository_name
    ? {
        owner: row.repository_owner,
        repo: row.repository_name,
        ref: row.repository_ref ?? "HEAD",
      }
    : null;

  return {
    id: row.id,
    task: row.task,
    repository,
    status: row.status,
    summary: row.summary,
    errorCode: row.error_code,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function createAgentHistoryRun(input: {
  id: string;
  ownerId: string;
  task: string;
  repository: AgentHistoryRepository | null;
}): Promise<boolean> {
  const database = getPool();
  if (!database) return false;

  const client = await database.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO agent_runs (
        id, owner_github_user_id, task,
        repository_owner, repository_name, repository_ref, status
      ) VALUES ($1, $2, $3, $4, $5, $6, 'planning')`,
      [
        input.id,
        input.ownerId,
        input.task,
        input.repository?.owner ?? null,
        input.repository?.repo ?? null,
        input.repository?.ref ?? null,
      ],
    );
    await client.query(
      `INSERT INTO agent_run_events (run_id, event_type, payload)
       VALUES ($1, 'run_started', $2::jsonb)`,
      [input.id, JSON.stringify({ hasRepository: Boolean(input.repository) })],
    );
    await client.query(
      `DELETE FROM agent_runs
       WHERE owner_github_user_id = $1
         AND id NOT IN (
           SELECT id FROM agent_runs
           WHERE owner_github_user_id = $1
           ORDER BY updated_at DESC
           LIMIT 100
         )`,
      [input.ownerId],
    );
    await client.query("COMMIT");
    return true;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      throw new AggregateError(
        [error, rollbackError],
        "Agent history transaction and rollback both failed.",
      );
    }
    throw new Error("Could not create agent history record.", { cause: error });
  } finally {
    client.release();
  }
}

export async function appendAgentHistoryEvent(
  ownerId: string,
  runId: string,
  eventType: AgentHistoryEventType,
  payload: Record<string, unknown>,
): Promise<void> {
  const database = getPool();
  if (!database) throw new Error("Agent history database is not configured.");

  const serializedPayload = JSON.stringify(payload);
  if (!serializedPayload || serializedPayload.length > 8000) {
    throw new Error("Agent history event payload exceeds the size limit.");
  }

  const result = await database.query(
    `INSERT INTO agent_run_events (run_id, event_type, payload)
     SELECT id, $3, $4::jsonb
     FROM agent_runs
     WHERE id = $1 AND owner_github_user_id = $2`,
    [runId, ownerId, eventType, serializedPayload],
  );

  if (result.rowCount !== 1) {
    throw new Error("Agent history run was not found for this account.");
  }
}

export async function finishAgentHistoryRun(input: {
  ownerId: string;
  runId: string;
  status: "planned" | "failed";
  summary?: string;
  errorCode?: string;
}): Promise<void> {
  const database = getPool();
  if (!database) throw new Error("Agent history database is not configured.");

  const result = await database.query(
    `UPDATE agent_runs
     SET status = $3,
         summary = $4,
         error_code = $5,
         updated_at = now()
     WHERE id = $1 AND owner_github_user_id = $2`,
    [
      input.runId,
      input.ownerId,
      input.status,
      input.summary?.slice(0, 1000) ?? null,
      input.errorCode?.slice(0, 100) ?? null,
    ],
  );

  if (result.rowCount !== 1) {
    throw new Error("Agent history run was not found for this account.");
  }
}

export async function listAgentHistoryRuns(
  ownerId: string,
  limit: number,
): Promise<AgentHistoryRun[]> {
  const database = getPool();
  if (!database) throw new Error("Agent history database is not configured.");

  const result = await database.query<RunRow>(
    `SELECT id, task, repository_owner, repository_name, repository_ref,
            status, summary, error_code, created_at, updated_at
     FROM agent_runs
     WHERE owner_github_user_id = $1
     ORDER BY updated_at DESC
     LIMIT $2`,
    [ownerId, limit],
  );

  return result.rows.map(mapRun);
}

export async function listAgentHistoryEvents(
  ownerId: string,
  runId: string,
): Promise<AgentHistoryEvent[] | null> {
  const database = getPool();
  if (!database) throw new Error("Agent history database is not configured.");

  const run = await database.query(
    "SELECT 1 FROM agent_runs WHERE id = $1 AND owner_github_user_id = $2",
    [runId, ownerId],
  );
  if (run.rowCount !== 1) return null;

  const result = await database.query<EventRow>(
    `SELECT events.id::text, events.event_type, events.payload, events.created_at
     FROM agent_run_events AS events
     INNER JOIN agent_runs AS runs ON runs.id = events.run_id
     WHERE runs.id = $1 AND runs.owner_github_user_id = $2
     ORDER BY events.id ASC`,
    [runId, ownerId],
  );

  return result.rows.map((row) => ({
    id: row.id,
    type: row.event_type,
    payload: row.payload,
    createdAt: row.created_at.toISOString(),
  }));
}

export async function closeAgentHistoryPool(): Promise<void> {
  if (!pool) return;
  const currentPool = pool;
  pool = null;
  await currentPool.end();
}
