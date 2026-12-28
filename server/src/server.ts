import Fastify from "fastify";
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

app.addHook("onClose", async () => {
  await closeAgentHistoryPool();
});

try {
  await app.listen({ port: env.PORT, host: env.HOST });
} catch (error) {
  app.log.error(error);
  process.exitCode = 1;
}
