export type AgentStatus =
  | "received"
  | "planning"
  | "waiting_approval"
  | "executing"
  | "verifying"
  | "completed"
  | "failed"
  | "cancelled";

export type AgentRun = {
  id: string;
  status: AgentStatus;
  stepCount: number;
  maxSteps: number;
  createdAt: string;
  updatedAt: string;
};

const allowedTransitions: Record<AgentStatus, readonly AgentStatus[]> = {
  received: ["planning", "cancelled"],
  planning: ["waiting_approval", "executing", "failed", "cancelled"],
  waiting_approval: ["executing", "cancelled"],
  executing: ["verifying", "failed", "cancelled"],
  verifying: ["executing", "completed", "failed", "cancelled"],
  completed: [],
  failed: [],
  cancelled: [],
};

export function createAgentRun(
  id: string,
  maxSteps = 12,
  now = new Date().toISOString(),
): AgentRun {
  if (!id.trim()) {
    throw new Error("Agent run id is required.");
  }

  if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 50) {
    throw new Error("maxSteps must be an integer between 1 and 50.");
  }

  return {
    id,
    status: "received",
    stepCount: 0,
    maxSteps,
    createdAt: now,
    updatedAt: now,
  };
}

export function transitionAgentRun(
  run: AgentRun,
  nextStatus: AgentStatus,
  now = new Date().toISOString(),
): AgentRun {
  if (!allowedTransitions[run.status].includes(nextStatus)) {
    throw new Error(`Invalid agent transition: ${run.status} -> ${nextStatus}`);
  }

  if (nextStatus === "executing" && run.stepCount >= run.maxSteps) {
    throw new Error("Agent step limit reached.");
  }

  return {
    ...run,
    status: nextStatus,
    stepCount: nextStatus === "executing" ? run.stepCount + 1 : run.stepCount,
    updatedAt: now,
  };
}
