import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { env } from "../config/env.js";
import { validateRepositoryPath } from "./github-repository.js";
import { getGitHubSessionForRequest } from "./github-oauth-routes.js";

const GITHUB_API = "https://api.github.com";
const requestSchema = z.object({
  owner: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/),
  repo: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/),
  baseRef: z.string().trim().min(1).max(250),
  task: z.string().trim().min(5).max(1000),
  summary: z.string().trim().min(1).max(1000),
  changes: z.array(z.object({
    path: z.string().min(1).max(500),
    originalSha: z.string().regex(/^[a-f0-9]{40}$/i),
    content: z.string().max(30000),
  }).strict()).min(1).max(5),
}).strict();

type GitHubSession = {
  token: string;
  login: string;
  expiresAt: number;
};

type GitHubObject = Record<string, unknown>;

function isRecord(value: unknown): value is GitHubObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function apiUrl(owner: string, repo: string, path: string): string {
  return `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}${path}`;
}

async function githubRequest(
  token: string,
  url: string,
  method: "GET" | "POST" | "DELETE",
  body?: unknown,
): Promise<unknown> {
  const init: RequestInit = {
    method,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "x-github-api-version": "2022-11-28",
    },
    signal: AbortSignal.timeout(20000),
  };

  if (body !== undefined) {
    init.body = JSON.stringify(body);
  }

  const response = await fetch(url, init);

  if (!response.ok) {
    const error = new Error(`GitHub API request failed with status ${response.status}.`);
    Object.assign(error, { status: response.status });
    throw error;
  }

  if (response.status === 204) return null;
  return response.json();
}

function readString(value: unknown, key: string): string {
  if (!isRecord(value) || typeof value[key] !== "string") {
    throw new Error(`GitHub response is missing ${key}.`);
  }

  return value[key] as string;
}

function validateBaseRef(value: string): string {
  if (
    value === "HEAD" ||
    value.length > 250 ||
    value.startsWith("-") ||
    value.endsWith("/") ||
    value.includes("..") ||
    /[\u0000-\u0020~^:?*\[]/.test(value) ||
    value.includes("\\")
  ) {
    throw new Error("Invalid base branch.");
  }

  return value;
}

function hasTrustedOrigin(request: FastifyRequest): boolean {
  if (!env.APP_BASE_URL) return false;
  return request.headers.origin === new URL(env.APP_BASE_URL).origin;
}

export async function registerApplyChangesRoutes(app: FastifyInstance): Promise<void> {
  app.post("/api/agent/apply-changes", async (request, reply) => {
    if (!hasTrustedOrigin(request)) {
      return reply.code(403).send({
        error: "UNTRUSTED_ORIGIN",
        message: "The request origin could not be verified.",
      });
    }

    const session: GitHubSession | null = await getGitHubSessionForRequest(request);
    if (!session) {
      return reply.code(401).send({
        error: "GITHUB_AUTH_REQUIRED",
        message: "Connect your GitHub account before applying changes.",
      });
    }

    const parsed = requestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: "INVALID_APPLY_REQUEST",
        message: "The change request is invalid or exceeds the allowed limits.",
      });
    }

    const input = parsed.data;
    let baseRef: string;
    let normalizedChanges: typeof input.changes;

    try {
      baseRef = validateBaseRef(input.baseRef);
      normalizedChanges = input.changes.map((change) => ({
        ...change,
        path: validateRepositoryPath(change.path),
      }));

      if (new Set(normalizedChanges.map((change) => change.path)).size !== normalizedChanges.length) {
        return reply.code(400).send({
          error: "DUPLICATE_CHANGE_PATH",
          message: "Each file may appear only once in a change request.",
        });
      }
    } catch {
      return reply.code(400).send({
        error: "INVALID_REPOSITORY_REFERENCE",
        message: "The branch or file path is invalid.",
      });
    }

    const totalSize = normalizedChanges.reduce(
      (total, change) => total + change.content.length,
      0,
    );
    if (totalSize > 100000) {
      return reply.code(413).send({
        error: "CHANGES_TOO_LARGE",
        message: "The proposed changes exceed the 100,000-character limit.",
      });
    }

    const taskTitle = input.task.replace(/\s+/g, " ").trim().slice(0, 70);
    let createdBranchName: string | undefined;

    try {
      const encodedRef = baseRef.split("/").map(encodeURIComponent).join("/");
      const refData = await githubRequest(
        session.token,
        apiUrl(input.owner, input.repo, `/git/ref/heads/${encodedRef}`),
        "GET",
      );
      const baseCommitSha = readString(
        isRecord(refData) ? refData.object : undefined,
        "sha",
      );

      const commitData = await githubRequest(
        session.token,
        apiUrl(input.owner, input.repo, `/git/commits/${encodeURIComponent(baseCommitSha)}`),
        "GET",
      );
      const baseTreeSha = readString(
        isRecord(commitData) ? commitData.tree : undefined,
        "sha",
      );

      const baseTreeData = await githubRequest(
        session.token,
        apiUrl(input.owner, input.repo, `/git/trees/${encodeURIComponent(baseTreeSha)}?recursive=1`),
        "GET",
      );
      if (!isRecord(baseTreeData) || !Array.isArray(baseTreeData.tree) || baseTreeData.truncated === true) {
        throw new Error("GitHub did not return a complete base tree.");
      }

      const treeByPath = new Map<string, { mode: string; type: string }>();
      for (const entry of baseTreeData.tree) {
        if (
          isRecord(entry) &&
          typeof entry.path === "string" &&
          typeof entry.mode === "string" &&
          typeof entry.type === "string"
        ) {
          treeByPath.set(entry.path, { mode: entry.mode, type: entry.type });
        }
      }

      const currentFiles = await Promise.all(
        normalizedChanges.map(async (change) => {
          const encodedPath = change.path.split("/").map(encodeURIComponent).join("/");
          const fileData = await githubRequest(
            session.token,
            apiUrl(input.owner, input.repo, `/contents/${encodedPath}?ref=${encodeURIComponent(baseCommitSha)}`),
            "GET",
          );

          const currentSha = readString(fileData, "sha");
          if (currentSha !== change.originalSha) {
            const error = new Error(`File changed since proposal: ${change.path}`);
            Object.assign(error, { conflict: true });
            throw error;
          }

          if (readString(fileData, "type") !== "file") {
            throw new Error("Only existing text files can be updated.");
          }

          const treeEntry = treeByPath.get(change.path);
          if (!treeEntry || treeEntry.type !== "blob" || !["100644", "100755"].includes(treeEntry.mode)) {
            throw new Error("Only regular repository files can be updated.");
          }

          return { ...change, mode: treeEntry.mode };
        }),
      );

      const treeData = await githubRequest(
        session.token,
        apiUrl(input.owner, input.repo, "/git/trees"),
        "POST",
        {
          base_tree: baseTreeSha,
          tree: currentFiles.map((change) => ({
            path: change.path,
            mode: change.mode,
            type: "blob",
            content: change.content,
          })),
        },
      );
      const treeSha = readString(treeData, "sha");

      const branchName = `agent/independent-ai-${Date.now()}-${randomBytes(4).toString("hex")}`;
      const commitDataNew = await githubRequest(
        session.token,
        apiUrl(input.owner, input.repo, "/git/commits"),
        "POST",
        {
          message: `AI: ${taskTitle.slice(0, 60)}`,
          tree: treeSha,
          parents: [baseCommitSha],
        },
      );
      const newCommitSha = readString(commitDataNew, "sha");

      await githubRequest(
        session.token,
        apiUrl(input.owner, input.repo, "/git/refs"),
        "POST",
        {
          ref: `refs/heads/${branchName}`,
          sha: newCommitSha,
        },
      );
      createdBranchName = branchName;

      const pullRequest = await githubRequest(
        session.token,
        apiUrl(input.owner, input.repo, "/pulls"),
        "POST",
        {
          title: `AI: ${taskTitle}`,
          body: [
            input.summary,
            "",
            "## 변경 파일",
            ...currentFiles.map((change) => `- \`${change.path}\``),
            "",
            "Created by Independent AI. Please review and run the project's tests before merging.",
          ].join("\n"),
          head: branchName,
          base: baseRef,
          draft: true,
        },
      );

      return reply.code(201).send({
        status: "pull_request_created",
        branch: branchName,
        commitSha: newCommitSha,
        pullRequest: {
          number: isRecord(pullRequest) ? pullRequest.number : undefined,
          url: isRecord(pullRequest) ? pullRequest.html_url : undefined,
          draft: isRecord(pullRequest) ? pullRequest.draft : true,
        },
      });
    } catch (error) {
      if (createdBranchName) {
        const encodedBranch = createdBranchName.split("/").map(encodeURIComponent).join("/");
        try {
          await githubRequest(
            session.token,
            apiUrl(input.owner, input.repo, `/git/refs/heads/${encodedBranch}`),
            "DELETE",
          );
        } catch (cleanupError) {
          request.log.error(
            { err: cleanupError, branch: createdBranchName },
            "Could not clean up branch after pull request creation failed",
          );
        }
      }

      const status = isRecord(error) && typeof error.status === "number"
        ? error.status
        : undefined;
      const conflict = isRecord(error) && error.conflict === true;

      request.log.warn(
        { status, conflict, owner: input.owner, repo: input.repo },
        "Could not apply approved GitHub changes",
      );

      if (conflict) {
        return reply.code(409).send({
          error: "STALE_CHANGE_PROPOSAL",
          message: "A selected file changed after the proposal was generated. Reload the files and generate a new proposal.",
        });
      }

      if (status === 401 || status === 403) {
        return reply.code(403).send({
          error: "GITHUB_WRITE_FORBIDDEN",
          message: "This GitHub account does not have permission to create a branch or pull request in this repository.",
        });
      }

      return reply.code(502).send({
        error: "GITHUB_APPLY_FAILED",
        message: "GitHub could not apply the proposed changes. No merge was performed.",
      });
    }
  });
}
