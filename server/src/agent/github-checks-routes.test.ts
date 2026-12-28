import { describe, expect, it } from "vitest";
import { deriveVerificationState, isNoChecksGracePeriodElapsed } from "./github-checks-routes.js";

describe("isNoChecksGracePeriodElapsed", () => {
  const nowMs = Date.parse("2026-12-28T12:00:00.000Z");

  it("expires after five minutes from the latest pull request update", () => {
    expect(isNoChecksGracePeriodElapsed("2026-12-28T11:54:59.000Z", nowMs)).toBe(true);
  });

  it("does not expire inside the five-minute window", () => {
    expect(isNoChecksGracePeriodElapsed("2026-12-28T11:55:01.000Z", nowMs)).toBe(false);
  });

  it("does not expire when the timestamp is invalid or in the future", () => {
    expect(isNoChecksGracePeriodElapsed("not-a-date", nowMs)).toBe(false);
    expect(isNoChecksGracePeriodElapsed("2026-12-28T12:01:00.000Z", nowMs)).toBe(false);
  });
});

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

  it("keeps waiting during the grace period when no checks exist yet", () => {
    expect(deriveVerificationState([], "pending", 0)).toBe("pending");
  });

  it("reports no checks after the grace period when no check data exists", () => {
    expect(deriveVerificationState([], "pending", 0, true)).toBe("no_checks");
  });

  it("keeps waiting for queued checks even after the no-check grace period", () => {
    expect(
      deriveVerificationState(
        [{ status: "queued", conclusion: null }],
        "pending",
        0,
        true,
      ),
    ).toBe("pending");
  });

  it("keeps waiting while legacy status contexts exist after the grace period", () => {
    expect(deriveVerificationState([], "pending", 1, true)).toBe("pending");
  });
});
