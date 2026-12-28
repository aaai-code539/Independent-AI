import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { getGitHubSessionForRequest } from "./github-oauth-routes.js";

const GITHUB_API = "https://api.github.com";
const NO_CHECKS_GRACE_PERIOD_MS = 5 * 60 * 1000;

type GitHubObject = Record<string, unknown>;

function isRecord(value: unknown): value is GitHubObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown, key: string): string {
  if (!isRecord(value) || typeof value[key] !== "string") {
    throw new Error(`GitHub response is missing ${key}.`);
  }

  return value[key] as string;
}

async function githubGet(token: string, url: string): Promise<unknown> {
  const response = await fetch(url, {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "x-github-api-version": "2022-11-28",
    },
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    const error = new Error(`GitHub API request failed with status ${response.status}.`);
    Object.assign(error, { status: response.status });
    throw error;
  }

  return response.json();
}

function apiUrl(owner: string, repo: string, path: string): string {
  return `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}${path}`;
}

function summarizeCheckRun(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) return null;

  const name = typeof value.name === "string" ? value.name.slice(0, 120) : "Unnamed check";
  const status = typeof value.status === "string" ? value.status : "unknown";
  const conclusion = typeof value.conclusion === "string" ? value.conclusion : null;
  const htmlUrl = typeof value.html_url === "string" && value.html_url.startsWith("https://github.com/")
    ? value.html_url
    : null;
  const detailsUrl = typeof value.details_url === "string" && value.details_url.startsWith("https://")
    ? value.details_url
    : null;

  return { name, status, conclusion, htmlUrl, detailsUrl };
}

export function isNoChecksGracePeriodElapsed(updatedAt: string, nowMs = Date.now()): boolean {
  const updatedAtMs = Date.parse(updatedAt);
  return Number.isFinite(updatedAtMs) && nowMs - updatedAtMs >= NO_CHECKS_GRACE_PERIOD_MS;
}

export function deriveVerificationState(
  checkRuns: Array<Record<string, unknown>>,
  combinedState: string,
  statusCount: number,
  noChecksGracePeriodElapsed = false,
): string {
  if (combinedState === "failure" || combinedState === "error") return "failure";

  if (checkRuns.some((check) =>
    check.status === "completed" &&
    ["failure", "timed_out", "cancelled", "action_required", "startup_failure"].includes(
      String(check.conclusion),
    ),
  )) {
    return "failure";
  }

  if (checkRuns.some((check) => check.status !== "completed")) return "pending";
  if (combinedState === "pending" && statusCount > 0) return "pending";

  if (
    checkRuns.length > 0 &&
    checkRuns.every((check) =>
      ["success", "skipped", "neutral"].includes(String(check.conclusion)),
    )
  ) {
    return "success";
  }

  if (combinedState === "success") return "success";
  if (noChecksGracePeriodElapsed && checkRuns.length === 0 && statusCount === 0) {
    return "no_checks";
  }
  return "pending";
}

export async function registerGitHubChecksRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/agent/github/repository/:owner/:repo/pulls/:number/checks", async (request, reply) => {
    const params = z.object({
      owner: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/),
      repo: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/),
      number: z.coerce.number().int().min(1).max(2147483647),
    }).safeParse(request.params);

    if (!params.success) {
      return reply.code(400).send({
        error: "INVALID_PULL_REQUEST_REFERENCE",
        message: "The GitHub repository or pull request number is invalid.",
      });
    }

    const session = await getGitHubSessionForRequest(request);
    if (!session) {
      return reply.code(401).send({
        error: "GITHUB_AUTH_REQUIRED",
        message: "Connect your GitHub account to inspect verification status.",
      });
    }

    const { owner, repo, number } = params.data;

    try {
      const pullRequest = await githubGet(
        session.token,
        apiUrl(owner, repo, `/pulls/${number}`),
      );
      const head = isRecord(pullRequest) ? pullRequest.head : undefined;
      const headSha = readString(head, "sha");
      const noChecksGracePeriodElapsed = isNoChecksGracePeriodElapsed(
        readString(pullRequest, "updated_at"),
      );

      const [checksBody, statusBody] = await Promise.all([
        githubGet(
          session.token,
          apiUrl(owner, repo, `/commits/${encodeURIComponent(headSha)}/check-runs?per_page=100`),
        ),
        githubGet(
          session.token,
          apiUrl(owner, repo, `/commits/${encodeURIComponent(headSha)}/status`),
        ),
      ]);

      const rawRuns = isRecord(checksBody) && Array.isArray(checksBody.check_runs)
        ? checksBody.check_runs
        : [];
      const checkRuns = rawRuns
        .map(summarizeCheckRun)
        .filter((item): item is Record<string, unknown> => item !== null);

      const combinedState = isRecord(statusBody) && typeof statusBody.state === "string"
        ? statusBody.state
        : "pending";
      const contexts = isRecord(statusBody) && Array.isArray(statusBody.statuses)
        ? statusBody.statuses.flatMap((item) => {
            if (!isRecord(item)) return [];
            return [{
              context: typeof item.context === "string" ? item.context.slice(0, 120) : "Status check",
              state: typeof item.state === "string" ? item.state : "unknown",
              targetUrl: typeof item.target_url === "string" && item.target_url.startsWith("https://")
                ? item.target_url
                : null,
            }];
          })
        : [];

      return reply.send({
        pullRequest: number,
        headSha,
        state: deriveVerificationState(
          checkRuns,
          combinedState,
          contexts.length,
          noChecksGracePeriodElapsed,
        ),
        combinedState,
        checkRuns,
        statuses: contexts,
        updatedAt: new Date().toISOString(),
      });
    } catch (error) {
      const status = isRecord(error) && typeof error.status === "number"
        ? error.status
        : undefined;
      request.log.warn({ status, owner, repo, number }, "Could not load GitHub verification status");

      if (status === 401 || status === 403) {
        return reply.code(403).send({
          error: "GITHUB_CHECKS_FORBIDDEN",
          message: "This GitHub account cannot read checks for the selected repository.",
        });
      }

      if (status === 404) {
        return reply.code(404).send({
          error: "PULL_REQUEST_NOT_FOUND",
          message: "The pull request or its verification data could not be found.",
        });
      }

      return reply.code(502).send({
        error: "GITHUB_CHECKS_UNAVAILABLE",
        message: "GitHub verification status could not be loaded. Try again later.",
      });
    }
  });
}
