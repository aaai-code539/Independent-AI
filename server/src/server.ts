import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { env } from "./config/env.js";
import { registerChatRoutes } from "./chat/routes.js";
import { registerAgentRoutes } from "./agent/routes.js";
import { registerRepositoryRoutes } from "./agent/repository-routes.js";
import { registerChangeProposalRoutes } from "./agent/change-proposal-routes.js";
import { registerGitHubOAuthRoutes } from "./agent/github-oauth-routes.js";
import { registerApplyChangesRoutes } from "./agent/apply-changes-routes.js";
import { registerGitHubChecksRoutes } from "./agent/github-checks-routes.js";
import { registerGitHubDiagnosisRoutes } from "./agent/github-diagnosis-routes.js";
import { registerGitHubWorkflowRoutes } from "./agent/github-workflow-routes.js";
import { registerAgentHistoryRoutes } from "./agent/history-routes.js";
import { closeAgentHistoryPool } from "./agent/history-store.js";

const app = Fastify({
  logger: true,
  bodyLimit: 512 * 1024,
});

app.get("/health", async () => ({
  status: "ok",
  service: "independent-ai-api",
}));

await registerChatRoutes(app);
await registerAgentRoutes(app);
await registerRepositoryRoutes(app);
await registerChangeProposalRoutes(app);
await registerGitHubOAuthRoutes(app);
await registerApplyChangesRoutes(app);
await registerGitHubChecksRoutes(app);
await registerGitHubDiagnosisRoutes(app);
await registerGitHubWorkflowRoutes(app);
await registerAgentHistoryRoutes(app);

const webRoot = resolve(
  fileURLToPath(new URL(".", import.meta.url)),
  "../../apps/web/compiled",
);

await app.register(fastifyStatic, {
  root: webRoot,
  wildcard: false,
  index: ["index.html"],
});

app.setNotFoundHandler(async (request, reply) => {
  if (request.url.startsWith("/api/")) {
    return reply.code(404).send({
      error: "Not Found",
      message: "The requested API endpoint does not exist.",
    });
  }

  return reply.sendFile("index.html");
});

app.addHook("onClose", async () => {
  await closeAgentHistoryPool();
});

try {
  await app.listen({ port: env.PORT, host: env.HOST });
} catch (error) {
  app.log.error(error);
  process.exitCode = 1;
}
