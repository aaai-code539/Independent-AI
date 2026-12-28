import { describe, expect, it } from "vitest";
import { validateRepositoryPath } from "./github-repository.js";

describe("validateRepositoryPath", () => {
  it("accepts normal nested source paths", () => {
    expect(validateRepositoryPath("src/features/chat.ts")).toBe(
      "src/features/chat.ts",
    );
  });

  it("rejects traversal and absolute paths", () => {
    expect(() => validateRepositoryPath("../secrets.txt")).toThrow(
      "Invalid repository file path",
    );
    expect(() => validateRepositoryPath("src/../../secrets.txt")).toThrow(
      "Invalid repository file path",
    );
    expect(() => validateRepositoryPath("/etc/passwd")).toThrow(
      "Invalid repository file path",
    );
  });

  it("rejects empty segments, backslashes, and control characters", () => {
    expect(() => validateRepositoryPath("src//main.ts")).toThrow();
    expect(() => validateRepositoryPath("src\\main.ts")).toThrow();
    expect(() => validateRepositoryPath("src/\u0000main.ts")).toThrow();
  });

  it("rejects empty and excessively long paths", () => {
    expect(() => validateRepositoryPath(" ")).toThrow();
    expect(() => validateRepositoryPath("a".repeat(501))).toThrow();
  });
});
