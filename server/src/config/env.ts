import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  HOST: z.string().min(1).default("0.0.0.0"),
  DATABASE_URL: z.preprocess((value) => value === "" ? undefined : value, z.string().url().optional()),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(20).default(5),
  MODEL_API_KEY: z.string().optional(),
  MODEL_API_BASE_URL: z.string().url().default("https://openrouter.ai/api/v1"),
  MODEL_NAME: z.string().min(1).default("openai/gpt-4o-mini"),
  MODEL_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(60000),
  GITHUB_AUTH_MODE: z.enum(["oauth_app", "github_app"]).default("oauth_app"),
  GITHUB_OAUTH_CLIENT_ID: z.string().optional(),
  GITHUB_OAUTH_CLIENT_SECRET: z.string().optional(),
  GITHUB_SESSION_SECRET: z.preprocess((value) => value === "" ? undefined : value, z.string().min(32).optional()),
  APP_BASE_URL: z.preprocess((value) => value === "" ? undefined : value, z.string().url().optional()),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  throw new Error("Invalid server environment configuration", {
    cause: parsed.error,
  });
}

export const env = parsed.data;
