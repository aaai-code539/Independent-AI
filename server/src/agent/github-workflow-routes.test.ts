import { describe, expect, it } from "vitest";
import { dispatchWorkflowBodySchema, isAgentCreatedBranch } from "./github-workflow-routes.js";

describe("dispatchWorkflowBodySchema", () => {
  it("requires an explicit confirmation", () => {
    expect(dispatchWorkflowBodySchema.safeParse({ workflowId: 1, inputs: {} }).success).toBe(false);
  });

  it("accepts confirmed dispatches with bounded string inputs", () => {
    expect(
      dispatchWorkflowBodySchema.safeParse({
        confirmed: true,
        workflowId: 10,
        inputs: { environment: "test", reason: "verify pull request" },
      }).success,
    ).toBe(true);
  });

  it("rejects non-string inputs and invalid input names", () => {
    expect(
      dispatchWorkflowBodySchema.safeParse({
        confirmed: true,
        workflowId: 10,
        inputs: { "bad key": "value" },
      }).success,
    ).toBe(false);
  });

  it("rejects more than ten inputs", () => {
    const inputs = Object.fromEntries(
      Array.from({ length: 11 }, (_, index) => ["input" + index, "value"]),
    );
    expect(dispatchWorkflowBodySchema.safeParse({ confirmed: true, workflowId: 10, inputs }).success).toBe(false);
  });

  it("rejects oversized combined input payloads", () => {
    expect(
      dispatchWorkflowBodySchema.safeParse({
        confirmed: true,
        workflowId: 10,
        inputs: { payload: "x".repeat(8000) },
      }).success,
    ).toBe(false);
  });

  it("rejects unknown body fields", () => {
    expect(
      dispatchWorkflowBodySchema.safeParse({
        confirmed: true,
        workflowId: 10,
        inputs: {},
        command: "npm test",
      }).success,
    ).toBe(false);
  });
});

describe("isAgentCreatedBranch", () => {
  it("accepts the branch format created by Independent AI", () => {
    expect(isAgentCreatedBranch("agent/independent-ai-1735387200000-deadbeef")).toBe(true);
  });

  it("rejects other branches and malformed refs", () => {
    expect(isAgentCreatedBranch("main")).toBe(false);
    expect(isAgentCreatedBranch("agent/independent-ai-../main")).toBe(false);
    expect(isAgentCreatedBranch("agent/independent-ai-branch/")).toBe(false);
  });
});
