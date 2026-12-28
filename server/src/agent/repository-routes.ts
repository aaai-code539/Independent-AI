import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  listRepositoryFiles,
  readRepositoryFile,
} from "./github-repository.js";

const paramsSchema = z.object({
  owner: z.string().min(1).max(100),
  repo: z.string().min(1).max(100),
}).strict();

const treeQuerySchema = z.object({
  ref: z.string().min(1).max(250).optional(),
}).strict();

const fileQuerySchema = z.object({
  path: z.string().min(1).max(500),
  ref: z.string().min(1).max(250).optional(),
}).strict();

export async function registerRepositoryRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/agent/repository/:owner/:repo/tree", async (request, reply) => {
    const params = paramsSchema.safeParse(request.params);
    const query = treeQuerySchema.safeParse(request.query);

    if (!params.success || !query.success) {
      return reply.code(400).send({
        error: "INVALID_REPOSITORY_REQUEST",
        message: "A valid owner, repository, and Git reference are required.",
      });
    }

    try {
      const files = await listRepositoryFiles(
        params.data.owner,
        params.data.repo,
        query.data.ref,
      );

      return reply.send({
        repository: `${params.data.owner}/${params.data.repo}`,
        ref: query.data.ref ?? "HEAD",
        truncated: files.length >= 5000,
        files,
      });
    } catch (error) {
      request.log.warn({ err: error }, "Could not list GitHub repository files");
      return reply.code(502).send({
        error: "REPOSITORY_READ_FAILED",
        message: "Could not read the repository from GitHub.",
      });
    }
  });

  app.get("/api/agent/repository/:owner/:repo/file", async (request, reply) => {
    const params = paramsSchema.safeParse(request.params);
    const query = fileQuerySchema.safeParse(request.query);

    if (!params.success || !query.success) {
      return reply.code(400).send({
        error: "INVALID_REPOSITORY_FILE_REQUEST",
        message: "A valid repository and file path are required.",
      });
    }

    try {
      const file = await readRepositoryFile(
        params.data.owner,
        params.data.repo,
        query.data.path,
        query.data.ref,
      );

      return reply.send({
        repository: `${params.data.owner}/${params.data.repo}`,
        ref: query.data.ref ?? "HEAD",
        file,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      const isValidationError = message.startsWith("Invalid ");

      request.log.warn({ err: error }, "Could not read GitHub repository file");
      return reply.code(isValidationError ? 400 : 502).send({
        error: isValidationError ? "INVALID_REPOSITORY_FILE_PATH" : "REPOSITORY_FILE_READ_FAILED",
        message: isValidationError
          ? "The requested file path or Git reference is invalid."
          : "Could not read the requested file from GitHub.",
      });
    }
  });
}
