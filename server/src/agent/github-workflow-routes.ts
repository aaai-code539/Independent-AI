import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { env } from "../config/env.js";
import { getGitHubSessionForRequest } from "./github-oauth-routes.js";

const GITHUB_API = "https://api.github.com";
const MAX_WORKFLOW_INPUTS = 10;
const MAX_WORKFLOW_INPUT_CHARS = 8000;

type GitHubObject = Record<string, unknown>;

const paramsSchema = z.object({
  owner: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/),
  repo: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/),
}).strict();

export const dispatchWorkflowBodySchema = z.object({
  confirmed: z.literal(true),
  workflowId: z.number().int().positive(),
  inputs: z.record(
    z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,49}$/),
    z.string().max(1000),
  ).default({}),
}).strict().superRefine((value, context) => {
  const entries = Object.entries(value.inputs);
  if (entries.length > MAX_WORKFLOW_INPUTS) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "At most ten workflow inputs are allowed.",
      path: ["inputs"],
    });
  }

  const totalCharacters = entries.reduce(
    (total, [key, input]) => total + key.length + input.length,
    0,
  );
  if (totalCharacters > MAX_WORKFLOW_INPUT_CHARS) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Workflow inputs exceed the size limit.",
      path: ["inputs"],
    });
  }
});

export function isAgentCreatedBranch(value: string): boolean {
  return value.startsWith("agent/independent-ai-") &&
    value.length <= 250 &&
    !value.includes("..") &&
    !value.endsWith("/") &&
    !value.includes("//");
}

function isRecord(value: unknown): value is GitHubObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasTrustedOrigin(request: FastifyRequest): boolean {
  if (!env.APP_BASE_URL) return false;
  return request.headers.origin === new URL(env.APP_BASE_URL).origin;
}

function apiUrl(owner: string, repo: string, path: string): string {
  return `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}${path}`;
}

async function githubRequest(
  token: string,
  url: string,
  method: "GET" | "POST",
  body?: unknown,
): Promise<{ status: number; body: unknown }> {
  const init: RequestInit = {
    method,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "x-github-api-version": "2022-11-28",
    },
    signal: AbortSignal.timeout(15000),
  };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
  }

  const response = await fetch(url, init);

  let responseBody: unknown = null;
  if (response.status !== 204) {
    const text = await response.text();
    if (text) {
      try {
        responseBody = JSON.parse(text);
      } catch (cause) {
        throw new Error("GitHub returned invalid JSON.", { cause });
      }
    }
  }

  if (!response.ok) {
    const error = new Error(`GitHub API request failed with status ${response.status}.`);
    Object.assign(error, { status: response.status, responseBody });
    throw error;
  }

  return { status: response.status, body: responseBody };
}

function readString(value: unknown, key: string): string {
  if (!isRecord(value) || typeof value[key] !== "string") {
    throw new Error(`GitHub response is missing ${key}.`);
  }
  return value[key] as string;
}

export async function registerGitHubWorkflowRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/agent/github/repository/:owner/:repo/workflows", async (request, reply) => {
    const params = paramsSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({
        error: "INVALID_REPOSITORY_REFERENCE",
        message: "The GitHub repository reference is invalid.",
      });
    }

    const session = await getGitHubSessionForRequest(request);
    if (!session) {
      return reply.code(401).send({
        error: "GITHUB_AUTH_REQUIRED",
        message: "Connect your GitHub App account before listing workflows.",
      });
    }

    if (session.authMode !== "github_app" || env.GITHUB_AUTH_MODE !== "github_app") {
      return reply.code(403).send({
        error: "GITHUB_APP_REQUIRED",
        message: "Switch the server to GitHub App mode to use on-demand workflow dispatch.",
      });
    }

    const { owner, repo } = params.data;
    try {
      const result = await githubRequest(
        session.token,
        apiUrl(owner, repo, "/actions/workflows?per_page=100"),
        "GET",
      );
      const workflows = isRecord(result.body) && Array.isArray(result.body.workflows)
        ? result.body.workflows.flatMap((item) => {
            if (!isRecord(item) || typeof item.id !== "number" || item.state !== "active") return [];
            return [{
              id: item.id,
              name: typeof item.name === "string" ? item.name.slice(0, 120) : "Unnamed workflow",
              path: typeof item.path === "string" ? item.path.slice(0, 250) : "",
              state: "active",
            }];
          })
        : [];

      return reply.send({ workflows });
    } catch (error) {
      const status = isRecord(error) && typeof error.status === "number" ? error.status : undefined;
      request.log.warn({ status, owner, repo }, "Could not list GitHub Actions workflows");
      if (status === 401 || status === 403) {
        return reply.code(403).send({
          error: "GITHUB_ACTIONS_PERMISSION_REQUIRED",
          message: "The GitHub App needs Actions read permission and must be installed on this repository.",
        });
      }
      if (status === 404) {
        return reply.code(404).send({
          error: "GITHUB_REPOSITORY_NOT_ACCESSIBLE",
          message: "This GitHub App cannot access the selected repository.",
        });
      }
      return reply.code(502).send({
        error: "GITHUB_WORKFLOWS_UNAVAILABLE",
        message: "GitHub Actions workflows could not be loaded. Try again later.",
      });
    }
  });

  app.post("/api/agent/github/repository/:owner/:repo/pulls/:number/dispatch-workflow", async (request, reply) => {
    if (!hasTrustedOrigin(request)) {
      return reply.code(403).send({
        error: "UNTRUSTED_ORIGIN",
        message: "The request origin could not be verified.",
      });
    }

    const params = z.object({
      ...paramsSchema.shape,
      number: z.coerce.number().int().min(1).max(2147483647),
    }).strict().safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({
        error: "INVALID_WORKFLOW_DISPATCH_REFERENCE",
        message: "The repository or pull request reference is invalid.",
      });
    }

    const session = await getGitHubSessionForRequest(request);
    if (!session) {
      return reply.code(401).send({
        error: "GITHUB_AUTH_REQUIRED",
        message: "Connect your GitHub App account before dispatching a workflow.",
      });
    }

    if (session.authMode !== "github_app" || env.GITHUB_AUTH_MODE !== "github_app") {
      return reply.code(403).send({
        error: "GITHUB_APP_REQUIRED",
        message: "Workflow dispatch requires a GitHub App user access token.",
      });
    }

    const body = dispatchWorkflowBodySchema.safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({
        error: "INVALID_WORKFLOW_DISPATCH_INPUT",
        message: "Explicit confirmation and valid, bounded workflow inputs are required.",
      });
    }

    const { owner, repo, number } = params.data;
    try {
      const pullResponse = await githubRequest(
        session.token,
        apiUrl(owner, repo, `/pulls/${number}`),
        "GET",
      );
      const pullRequest = pullResponse.body;
      const head = isRecord(pullRequest) ? pullRequest.head : undefined;
      const headRepository = isRecord(head) ? head.repo : undefined;
      const headFullName = isRecord(headRepository) && typeof headRepository.full_name === "string"
        ? headRepository.full_name
        : "";
      const headRef = readString(head, "ref");
      const author = isRecord(pullRequest) && isRecord(pullRequest.user)
        ? pullRequest.user.login
        : "";
      const isOpenDraft = isRecord(pullRequest) &&
        pullRequest.state === "open" &&
        pullRequest.draft === true &&
        pullRequest.merged !== true;

      if (
        !isOpenDraft ||
        author !== session.login ||
        headFullName.toLowerCase() !== `${owner}/${repo}`.toLowerCase() ||
        !isAgentCreatedBranch(headRef)
      ) {
        return reply.code(403).send({
          error: "WORKFLOW_DISPATCH_NOT_ALLOWED",
          message: "Workflows can only run on an open draft PR created by this connected account on an Independent AI branch in the same repository.",
        });
      }

      const workflowList = await githubRequest(
        session.token,
        apiUrl(owner, repo, "/actions/workflows?per_page=100"),
        "GET",
      );
      const workflows = isRecord(workflowList.body) && Array.isArray(workflowList.body.workflows)
        ? workflowList.body.workflows
        : [];
      const selectedWorkflow = workflows.find((item) =>
        isRecord(item) &&
        item.id === body.data.workflowId &&
        item.state === "active",
      );
      if (!selectedWorkflow) {
        return reply.code(404).send({
          error: "ACTIVE_WORKFLOW_NOT_FOUND",
          message: "Select an active workflow from this repository.",
        });
      }

      await githubRequest(
        session.token,
        apiUrl(owner, repo, `/actions/workflows/${body.data.workflowId}/dispatches`),
        "POST",
        { ref: headRef, inputs: body.data.inputs },
      );

      return reply.code(202).send({
        status: "dispatch_requested",
        pullRequest: number,
        workflow: {
          id: body.data.workflowId,
          name: isRecord(selectedWorkflow) && typeof selectedWorkflow.name === "string"
            ? selectedWorkflow.name
            : "Workflow",
        },
        ref: headRef,
        dispatchedAt: new Date().toISOString(),
      });
    } catch (error) {
      const status = isRecord(error) && typeof error.status === "number" ? error.status : undefined;
      request.log.warn({ status, owner, repo, number }, "Could not dispatch GitHub Actions workflow");
      if (status === 401 || status === 403) {
        return reply.code(403).send({
          error: "GITHUB_ACTIONS_WRITE_PERMISSION_REQUIRED",
          message: "The GitHub App needs Actions write permission and must be installed on this repository.",
        });
      }
      if (status === 404) {
        return reply.code(404).send({
          error: "GITHUB_WORKFLOW_NOT_FOUND",
          message: "The workflow or pull request could not be found.",
        });
      }
      if (status === 422) {
        return reply.code(422).send({
          error: "WORKFLOW_DISPATCH_REJECTED",
          message: "GitHub rejected this dispatch. Check that the workflow supports workflow_dispatch and accepts the supplied inputs.",
        });
      }
      return reply.code(502).send({
        error: "GITHUB_WORKFLOW_DISPATCH_FAILED",
        message: "GitHub could not accept the workflow request. Try again later.",
      });
    }
  });
}
