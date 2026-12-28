import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { env } from "../config/env.js";
import { requestChatCompletion, type ChatMessage } from "../models/openai-compatible.js";

const chatRequestSchema = z.object({
  mode: z.enum(["general", "ui_design"]).default("general"),
  messages: z.array(
    z.object({
      role: z.enum(["user", "assistant"]),
      content: z.string().trim().min(1).max(12000),
    }),
  ).min(1).max(40),
}).strict();

export async function registerChatRoutes(app: FastifyInstance): Promise<void> {
  app.post("/api/chat", async (request, reply) => {
    const parsed = chatRequestSchema.safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({
        error: "INVALID_CHAT_REQUEST",
        message: "messages must contain 1–40 valid chat messages.",
      });
    }

    if (!env.MODEL_API_KEY) {
      return reply.code(503).send({
        error: "MODEL_PROVIDER_NOT_CONFIGURED",
        message: "Set MODEL_API_KEY on the server before using chat.",
      });
    }

    const controller = new AbortController();
    const abortIfDisconnected = (): void => {
      if (!reply.raw.writableEnded) controller.abort();
    };

    reply.raw.on("close", abortIfDisconnected);

    let upstream: Response;

    try {
      upstream = await requestChatCompletion(
        {
          apiKey: env.MODEL_API_KEY,
          baseUrl: env.MODEL_API_BASE_URL,
          model: env.MODEL_NAME,
          timeoutMs: env.MODEL_REQUEST_TIMEOUT_MS,
        },
        [
          ...(parsed.data.mode === "ui_design"
            ? [{
                role: "system" as const,
                content: [
                  "You are a senior product designer and frontend engineer specializing in high-quality user interfaces.",
                  "For UI tasks, first identify the user goal, content hierarchy, key states, and responsive constraints.",
                  "Produce polished, implementation-ready interfaces with deliberate spacing, typography, color contrast, visual hierarchy, and consistent components.",
                  "Cover mobile and desktop layouts, loading/empty/error/success states, keyboard accessibility, semantic HTML, and reduced-motion preferences when relevant.",
                  "Respect the existing framework and design system. Inspect provided code before proposing changes; avoid unnecessary rewrites and invented dependencies.",
                  "Explain important tradeoffs briefly. Never claim code was run or verified unless actual test results are available.",
                ].join(" "),
              }]
            : []),
          ...parsed.data.messages,
        ] as ChatMessage[],
        controller.signal,
      );
    } catch (error) {
      request.log.error({ err: error }, "Model provider request failed");
      reply.raw.off("close", abortIfDisconnected);
      return reply.code(502).send({
        error: "MODEL_PROVIDER_UNAVAILABLE",
        message: "The model provider could not be reached.",
      });
    }

    if (!upstream.ok || !upstream.body) {
      const providerStatus = upstream.status;
      let providerMessage = "The model provider rejected the request.";

      try {
        const body = await upstream.text();
        if (body.length > 0) providerMessage = body.slice(0, 1000);
      } catch (error) {
        request.log.warn({ err: error }, "Could not read provider error body");
      }

      reply.raw.off("close", abortIfDisconnected);
      request.log.warn({ providerStatus, providerMessage }, "Model provider returned an error");
      return reply.code(502).send({
        error: "MODEL_PROVIDER_ERROR",
        message: "The model provider returned an error.",
        providerStatus,
      });
    }

    reply.hijack();
    reply.raw.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });

    try {
      for await (const chunk of upstream.body) {
        if (controller.signal.aborted || reply.raw.destroyed) break;
        if (!reply.raw.write(chunk)) {
          await new Promise<void>((resolve) => reply.raw.once("drain", resolve));
        }
      }
      if (!reply.raw.destroyed && !reply.raw.writableEnded) reply.raw.end();
    } catch (error) {
      if (!controller.signal.aborted) {
        request.log.error({ err: error }, "Streaming model response failed");
        if (!reply.raw.destroyed && !reply.raw.writableEnded) {
          reply.raw.write("data: [DONE]\n\n");
          reply.raw.end();
        }
      }
    } finally {
      reply.raw.off("close", abortIfDisconnected);
    }
  });
}
