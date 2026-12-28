import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  HOST: z.string().min(1).default("0.0.0.0"),
  MODEL_API_KEY: z.string().optional(),
  GITHUB_TOKEN: z.string().optional(),
  MODEL_API_BASE_URL: z.string().url().default("https://openrouter.ai/api/v1"),
  MODEL_NAME: z.string().min(1).default("openai/gpt-4o-mini"),
  MODEL_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(60000),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  throw new Error("Invalid server environment configuration", {
    cause: parsed.error,
  });
}

export const env = parsed.data;
