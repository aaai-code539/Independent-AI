import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { getGitHubSessionForRequest } from "./github-oauth-routes.js";
import {
  listAgentHistoryEvents,
  listAgentHistoryRuns,
} from "./history-store.js";

const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
}).strict();

const runParamsSchema = z.object({
  id: z.string().uuid(),
}).strict();

function ownerIdFromSession(session: { githubUserId?: number }): string | null {
  return typeof session.githubUserId === "number"
    ? String(session.githubUserId)
    : null;
}

export async function registerAgentHistoryRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/agent/runs", async (request, reply) => {
    const session = await getGitHubSessionForRequest(request);
    if (!session) {
      return reply.code(401).send({
        error: "GITHUB_AUTH_REQUIRED",
        message: "Connect your GitHub account to access agent history.",
      });
    }

    const ownerId = ownerIdFromSession(session);
    if (!ownerId) {
      return reply.code(401).send({
        error: "GITHUB_RECONNECT_REQUIRED",
        message: "Reconnect GitHub to enable account-bound agent history.",
      });
    }

    const query = listQuerySchema.safeParse(request.query);
    if (!query.success) {
      return reply.code(400).send({
        error: "INVALID_HISTORY_QUERY",
        message: "limit must be between 1 and 100.",
      });
    }

    try {
      const runs = await listAgentHistoryRuns(ownerId, query.data.limit);
      return reply.send({ runs });
    } catch (error) {
      request.log.error({ err: error }, "Could not load agent history");
      return reply.code(503).send({
        error: "AGENT_HISTORY_UNAVAILABLE",
        message: "Agent history storage is unavailable. Check the server database configuration.",
      });
    }
  });

  app.get("/api/agent/runs/:id/events", async (request, reply) => {
    const session = await getGitHubSessionForRequest(request);
    if (!session) {
      return reply.code(401).send({
        error: "GITHUB_AUTH_REQUIRED",
        message: "Connect your GitHub account to access agent history.",
      });
    }

    const ownerId = ownerIdFromSession(session);
    if (!ownerId) {
      return reply.code(401).send({
        error: "GITHUB_RECONNECT_REQUIRED",
        message: "Reconnect GitHub to enable account-bound agent history.",
      });
    }

    const params = runParamsSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({
        error: "INVALID_AGENT_RUN_ID",
        message: "The agent run ID is invalid.",
      });
    }

    try {
      const events = await listAgentHistoryEvents(ownerId, params.data.id);
      if (!events) {
        return reply.code(404).send({
          error: "AGENT_RUN_NOT_FOUND",
          message: "This agent run does not exist or does not belong to this account.",
        });
      }
      return reply.send({ events });
    } catch (error) {
      request.log.error({ err: error }, "Could not load agent history events");
      return reply.code(503).send({
        error: "AGENT_HISTORY_UNAVAILABLE",
        message: "Agent history storage is unavailable. Check the server database configuration.",
      });
    }
  });
}
