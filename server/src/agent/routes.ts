import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { env } from "../config/env.js";
import { requestChatCompletionOnce } from "../models/openai-compatible.js";
import { getGitHubSessionForRequest } from "./github-oauth-routes.js";
import {
  appendAgentHistoryEvent,
  createAgentHistoryRun,
  finishAgentHistoryRun,
} from "./history-store.js";
import { listRepositoryFiles, readRepositoryFile } from "./github-repository.js";

const planRequestSchema = z.object({
  task: z.string().trim().min(5).max(6000),
  repositoryContext: z.string().max(12000).optional(),
  repository: z.object({
    owner: z.string().min(1).max(100),
    repo: z.string().min(1).max(100),
    ref: z.string().min(1).max(250).optional(),
  }).strict().optional(),
}).strict();

const planSchema = z.object({
  summary: z.string().min(1).max(1000),
  assumptions: z.array(z.string().max(500)).max(8),
  steps: z.array(z.object({
    title: z.string().min(1).max(120),
    description: z.string().min(1).max(1000),
    files: z.array(z.string().max(300)).max(20),
  }).strict()).min(1).max(8),
  verification: z.array(z.string().min(1).max(500)).min(1).max(8),
}).strict();

const responseEnvelopeSchema = z.object({
  choices: z.array(z.object({
    message: z.object({
      content: z.string(),
    }),
  })).min(1),
});

function parsePlanContent(content: string): unknown {
  const normalized = content
    .trim()
    .replace(/^\`\`\`(?:json)?\s*/i, "")
    .replace(/\s*\`\`\`$/, "");

  return JSON.parse(normalized);
}

async function createRepositoryContext(
  owner: string,
  repository: string,
  ref: string,
): Promise<string> {
  const files = await listRepositoryFiles(owner, repository, ref);
  const fileList = files
    .slice(0, 120)
    .map((file) => file.path)
    .join("\n");

  const preferredPaths = [
    "README.md",
    "package.json",
    "server/package.json",
    "apps/web/package.json",
    "server/src/server.ts",
    "src/server.ts",
  ];

  const selected = preferredPaths
    .filter((path) => files.some((file) => file.path === path))
    .slice(0, 4);

  const fileContents = await Promise.all(
    selected.map(async (path) => {
      const file = await readRepositoryFile(owner, repository, path, ref);
      return `--- ${path} ---\n${file.content.slice(0, 4500)}`;
    }),
  );

  return [
    `Repository: ${owner}/${repository}`,
    `Ref: ${ref}`,
    "File list (first 120 files):",
    fileList,
    "Selected file contents:",
    fileContents.join("\n\n"),
  ].join("\n\n").slice(0, 16000);
}

export async function registerAgentRoutes(app: FastifyInstance): Promise<void> {
  app.post("/api/agent/plan", async (request, reply) => {
    const parsed = planRequestSchema.safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({
        error: "INVALID_AGENT_REQUEST",
        message: "task must contain 5–6000 characters and repository fields must be valid.",
      });
    }

    if (!env.MODEL_API_KEY) {
      return reply.code(503).send({
        error: "MODEL_PROVIDER_NOT_CONFIGURED",
        message: "Set MODEL_API_KEY on the server before using the agent.",
      });
    }

    const session = await getGitHubSessionForRequest(request);
    const historyOwnerId = typeof session?.githubUserId === "number"
      ? String(session.githubUserId)
      : null;
    const historyRunId = historyOwnerId && env.DATABASE_URL ? randomUUID() : null;
    let historySaved = false;

    if (historyOwnerId && historyRunId) {
      try {
        historySaved = await createAgentHistoryRun({
          id: historyRunId,
          ownerId: historyOwnerId,
          task: parsed.data.task,
          repository: parsed.data.repository
            ? {
                owner: parsed.data.repository.owner,
                repo: parsed.data.repository.repo,
                ref: parsed.data.repository.ref ?? "HEAD",
              }
            : null,
        });
      } catch (error) {
        request.log.warn({ err: error }, "Could not create persistent agent history");
      }
    }

    const recordHistoryFailure = async (errorCode: string): Promise<void> => {
      if (!historySaved || !historyOwnerId || !historyRunId) return;

      try {
        await finishAgentHistoryRun({
          ownerId: historyOwnerId,
          runId: historyRunId,
          status: "failed",
          errorCode,
        });
        await appendAgentHistoryEvent(
          historyOwnerId,
          historyRunId,
          "run_failed",
          { errorCode },
        );
      } catch (error) {
        request.log.warn({ err: error, errorCode }, "Could not update failed agent history");
      }
    };

    let repositoryContext = parsed.data.repositoryContext ?? "";
    const repository = parsed.data.repository;

    if (repository) {
      try {
        const ref = repository.ref ?? "HEAD";
        const fetchedContext = await createRepositoryContext(
          repository.owner,
          repository.repo,
          ref,
        );
        repositoryContext = [repositoryContext, fetchedContext]
          .filter(Boolean)
          .join("\n\n")
          .slice(0, 16000);

        if (historySaved && historyOwnerId && historyRunId) {
          try {
            await appendAgentHistoryEvent(
              historyOwnerId,
              historyRunId,
              "repository_inspected",
              { repository: `${repository.owner}/${repository.repo}`, ref },
            );
          } catch (error) {
            request.log.warn({ err: error }, "Could not record repository inspection event");
          }
        }
      } catch (error) {
        await recordHistoryFailure("AGENT_REPOSITORY_READ_FAILED");
        request.log.warn({ err: error }, "Could not inspect repository for agent plan");
        return reply.code(502).send({
          error: "AGENT_REPOSITORY_READ_FAILED",
          message: "The agent could not inspect that public GitHub repository.",
        });
      }
    }

    const controller = new AbortController();
    request.raw.on("aborted", () => controller.abort());

    let upstream: Response;

    try {
      upstream = await requestChatCompletionOnce(
        {
          apiKey: env.MODEL_API_KEY,
          baseUrl: env.MODEL_API_BASE_URL,
          model: env.MODEL_NAME,
          timeoutMs: env.MODEL_REQUEST_TIMEOUT_MS,
        },
        [
          {
            role: "system",
            content: [
              "You are the planning component of a repository coding agent.",
              "Create a small, concrete implementation plan based only on supplied task and repository context.",
              "Do not claim files were changed or tests were run.",
              "If repository context is missing, state assumptions instead of inventing file paths.",
              "Return only valid JSON with keys: summary, assumptions, steps, verification.",
              "Each step must have title, description, files. verification must contain testable checks.",
            ].join(" "),
          },
          {
            role: "user",
            content: [
              `Task:\n${parsed.data.task}`,
              repositoryContext
                ? `Repository context:\n${repositoryContext}`
                : "No repository context was supplied.",
            ].join("\n\n"),
          },
        ],
        controller.signal,
      );
    } catch (error) {
      await recordHistoryFailure("AGENT_PLANNER_UNAVAILABLE");
      request.log.error({ err: error }, "Agent planner request failed");
      return reply.code(502).send({
        error: "AGENT_PLANNER_UNAVAILABLE",
        message: "The agent planner could not reach the model provider.",
      });
    }

    if (!upstream.ok) {
      await recordHistoryFailure("AGENT_PLANNER_PROVIDER_ERROR");
      request.log.warn({ providerStatus: upstream.status }, "Agent planner provider error");
      return reply.code(502).send({
        error: "AGENT_PLANNER_PROVIDER_ERROR",
        message: "The model provider rejected the planning request.",
        providerStatus: upstream.status,
      });
    }

    try {
      const rawBody: unknown = await upstream.json();
      const envelope = responseEnvelopeSchema.safeParse(rawBody);

      if (!envelope.success) {
        await recordHistoryFailure("INVALID_MODEL_RESPONSE");
        return reply.code(502).send({
          error: "INVALID_MODEL_RESPONSE",
          message: "The model returned an unexpected response.",
        });
      }

      const firstChoice = envelope.data.choices[0];

      if (!firstChoice) {
        await recordHistoryFailure("INVALID_MODEL_RESPONSE");
        return reply.code(502).send({
          error: "INVALID_MODEL_RESPONSE",
          message: "The model returned no plan content.",
        });
      }

      const planValue = parsePlanContent(firstChoice.message.content);
      const plan = planSchema.safeParse(planValue);

      if (!plan.success) {
        await recordHistoryFailure("INVALID_AGENT_PLAN");
        request.log.warn({ issues: plan.error.issues }, "Agent plan failed validation");
        return reply.code(502).send({
          error: "INVALID_AGENT_PLAN",
          message: "The model returned a plan that did not pass validation.",
        });
      }

      if (historySaved && historyOwnerId && historyRunId) {
        try {
          await finishAgentHistoryRun({
            ownerId: historyOwnerId,
            runId: historyRunId,
            status: "planned",
            summary: plan.data.summary,
          });
          await appendAgentHistoryEvent(
            historyOwnerId,
            historyRunId,
            "plan_created",
            {
              summary: plan.data.summary,
              stepCount: plan.data.steps.length,
              verificationCount: plan.data.verification.length,
            },
          );
        } catch (error) {
          request.log.warn({ err: error }, "Could not finalize persistent agent history");
          historySaved = false;
        }
      }

      return reply.send({
        plan: plan.data,
        repository: repository
          ? {
              owner: repository.owner,
              repo: repository.repo,
              ref: repository.ref ?? "HEAD",
            }
          : null,
        history: {
          saved: historySaved,
          runId: historySaved ? historyRunId : null,
        },
      });
    } catch (error) {
      await recordHistoryFailure("INVALID_AGENT_PLAN_JSON");
      request.log.warn({ err: error }, "Could not parse agent plan");
      return reply.code(502).send({
        error: "INVALID_AGENT_PLAN_JSON",
        message: "The model did not return valid JSON for the plan.",
      });
    }
  });
}
