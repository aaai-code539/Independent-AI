import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { env } from "../config/env.js";
import { requestChatCompletionOnce } from "../models/openai-compatible.js";

const planRequestSchema = z.object({
  task: z.string().trim().min(5).max(6000),
  repositoryContext: z.string().max(12000).optional(),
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

export async function registerAgentRoutes(app: FastifyInstance): Promise<void> {
  app.post("/api/agent/plan", async (request, reply) => {
    const parsed = planRequestSchema.safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({
        error: "INVALID_AGENT_REQUEST",
        message: "task must contain 5–6000 characters.",
      });
    }

    if (!env.MODEL_API_KEY) {
      return reply.code(503).send({
        error: "MODEL_PROVIDER_NOT_CONFIGURED",
        message: "Set MODEL_API_KEY on the server before using the agent.",
      });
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
              "Create a small, concrete implementation plan.",
              "Do not claim files were inspected or changed.",
              "If repository context is missing, state assumptions instead of inventing file paths.",
              "Return only valid JSON with keys: summary, assumptions, steps, verification.",
              "Each step must have title, description, files. verification must contain testable checks.",
            ].join(" "),
          },
          {
            role: "user",
            content: [
              `Task:\n${parsed.data.task}`,
              parsed.data.repositoryContext
                ? `Repository context:\n${parsed.data.repositoryContext}`
                : "No repository context was supplied.",
            ].join("\n\n"),
          },
        ],
        controller.signal,
      );
    } catch (error) {
      request.log.error({ err: error }, "Agent planner request failed");
      return reply.code(502).send({
        error: "AGENT_PLANNER_UNAVAILABLE",
        message: "The agent planner could not reach the model provider.",
      });
    }

    if (!upstream.ok) {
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
        return reply.code(502).send({
          error: "INVALID_MODEL_RESPONSE",
          message: "The model returned an unexpected response.",
        });
      }

      const firstChoice = envelope.data.choices[0];

      if (!firstChoice) {
        return reply.code(502).send({
          error: "INVALID_MODEL_RESPONSE",
          message: "The model returned no plan content.",
        });
      }

      const planValue = parsePlanContent(firstChoice.message.content);
      const plan = planSchema.safeParse(planValue);

      if (!plan.success) {
        request.log.warn({ issues: plan.error.issues }, "Agent plan failed validation");
        return reply.code(502).send({
          error: "INVALID_AGENT_PLAN",
          message: "The model returned a plan that did not pass validation.",
        });
      }

      return reply.send({ plan: plan.data });
    } catch (error) {
      request.log.warn({ err: error }, "Could not parse agent plan");
      return reply.code(502).send({
        error: "INVALID_AGENT_PLAN_JSON",
        message: "The model did not return valid JSON for the plan.",
      });
    }
  });
}
