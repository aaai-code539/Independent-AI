import { describe, expect, it } from "vitest";
import {
  createAgentRun,
  transitionAgentRun,
  type AgentRun,
} from "./state.js";

describe("agent run state", () => {
  it("starts in received state with a stable timestamp", () => {
    const run = createAgentRun("run-1", 4, "2026-12-28T00:00:00.000Z");

    expect(run).toEqual({
      id: "run-1",
      status: "received",
      stepCount: 0,
      maxSteps: 4,
      createdAt: "2026-12-28T00:00:00.000Z",
      updatedAt: "2026-12-28T00:00:00.000Z",
    });
  });

  it("allows a normal plan, execute, verify, complete flow", () => {
    let run: AgentRun = createAgentRun("run-2", 3);
    run = transitionAgentRun(run, "planning");
    run = transitionAgentRun(run, "executing");
    run = transitionAgentRun(run, "verifying");
    run = transitionAgentRun(run, "completed");

    expect(run.status).toBe("completed");
    expect(run.stepCount).toBe(1);
  });

  it("rejects transitions from terminal states", () => {
    const completed = transitionAgentRun(
      transitionAgentRun(createAgentRun("run-3"), "cancelled"),
      "completed",
    );

    expect(() => transitionAgentRun(completed, "planning")).toThrow(
      "Invalid agent transition",
    );
  });

  it("enforces the execution step limit", () => {
    let run: AgentRun = createAgentRun("run-4", 1);
    run = transitionAgentRun(run, "planning");
    run = transitionAgentRun(run, "executing");
    run = transitionAgentRun(run, "verifying");
    run = transitionAgentRun(run, "executing");

    expect(run.stepCount).toBe(2);
    expect(() => transitionAgentRun(run, "verifying")).not.toThrow();
    expect(() => transitionAgentRun(run, "executing")).toThrow(
      "Agent step limit reached",
    );
  });

  it("rejects invalid identifiers and limits", () => {
    expect(() => createAgentRun("  ")).toThrow("id is required");
    expect(() => createAgentRun("run-5", 0)).toThrow("maxSteps");
    expect(() => createAgentRun("run-6", 51)).toThrow("maxSteps");
  });
});
