import { describe, expect, it } from "vitest";
import { deriveVerificationState } from "./github-checks-routes.js";

describe("deriveVerificationState", () => {
  it("reports failure when the combined commit status fails", () => {
    expect(deriveVerificationState([], "failure", 1)).toBe("failure");
  });

  it("reports failure when an individual check run fails", () => {
    expect(
      deriveVerificationState(
        [{ status: "completed", conclusion: "failure" }],
        "pending",
        0,
      ),
    ).toBe("failure");
  });

  it("stays pending while a check run is in progress", () => {
    expect(
      deriveVerificationState(
        [{ status: "in_progress", conclusion: null }],
        "pending",
        0,
      ),
    ).toBe("pending");
  });

  it("stays pending while commit status contexts are pending", () => {
    expect(
      deriveVerificationState(
        [{ status: "completed", conclusion: "success" }],
        "pending",
        1,
      ),
    ).toBe("pending");
  });

  it("reports success when all completed check runs pass", () => {
    expect(
      deriveVerificationState(
        [
          { status: "completed", conclusion: "success" },
          { status: "completed", conclusion: "skipped" },
        ],
        "pending",
        0,
      ),
    ).toBe("success");
  });

  it("reports success from combined commit status", () => {
    expect(deriveVerificationState([], "success", 1)).toBe("success");
  });

  it("does not claim success when no checks exist yet", () => {
    expect(deriveVerificationState([], "pending", 0)).toBe("pending");
  });
});
