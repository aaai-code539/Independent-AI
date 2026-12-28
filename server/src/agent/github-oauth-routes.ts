import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { env } from "../config/env.js";

const SESSION_COOKIE = "independent_ai_github";
const STATE_COOKIE = "independent_ai_github_state";
const SESSION_TTL_SECONDS = 8 * 60 * 60;
const STATE_TTL_SECONDS = 10 * 60;

export type GitHubAuthMode = "oauth_app" | "github_app";

type GitHubSession = {
  token: string;
  login: string;
  expiresAt: number;
  authMode: GitHubAuthMode;
  githubUserId?: number;
};

const callbackQuerySchema = z.object({
  code: z.string().min(1).max(200),
  state: z.string().min(32).max(200),
}).strict();

function oauthEnabled(): boolean {
  return Boolean(
    env.GITHUB_OAUTH_CLIENT_ID &&
    env.GITHUB_OAUTH_CLIENT_SECRET &&
    env.GITHUB_SESSION_SECRET &&
    env.APP_BASE_URL,
  );
}

function cookieValue(request: FastifyRequest, name: string): string | undefined {
  const header = request.headers.cookie;
  if (!header) return undefined;

  for (const part of header.split(";")) {
    const [key, ...valueParts] = part.trim().split("=");
    if (key === name) return valueParts.join("=");
  }

  return undefined;
}

function cookieOptions(maxAge: number, path = "/api/agent"): string {
  return `Path=${path}; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

function sessionKey(): Buffer {
  if (!env.GITHUB_SESSION_SECRET) {
    throw new Error("GitHub session encryption is not configured.");
  }

  return createHash("sha256").update(env.GITHUB_SESSION_SECRET).digest();
}

function encryptSession(session: GitHubSession): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", sessionKey(), iv);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(session), "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return Buffer.concat([iv, tag, encrypted]).toString("base64url");
}

function decryptSession(value: string): GitHubSession | null {
  try {
    const payload = Buffer.from(value, "base64url");
    if (payload.length < 29 || payload.length > 4096) return null;

    const iv = payload.subarray(0, 12);
    const tag = payload.subarray(12, 28);
    const encrypted = payload.subarray(28);
    const decipher = createDecipheriv("aes-256-gcm", sessionKey(), iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([
      decipher.update(encrypted),
      decipher.final(),
    ]).toString("utf8");
    const parsed: unknown = JSON.parse(plaintext);

    const schema = z.object({
      token: z.string().min(1).max(500),
      login: z.string().min(1).max(100),
      expiresAt: z.number().int(),
      authMode: z.enum(["oauth_app", "github_app"]).optional(),
      githubUserId: z.number().int().positive().optional(),
    }).strict();

    const result = schema.safeParse(parsed);
    if (!result.success || result.data.expiresAt <= Date.now()) return null;

    return {
      token: result.data.token,
      login: result.data.login,
      expiresAt: result.data.expiresAt,
      authMode: result.data.authMode ?? "oauth_app",
      ...(result.data.githubUserId !== undefined
        ? { githubUserId: result.data.githubUserId }
        : {}),
    };
  } catch {
    return null;
  }
}

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length &&
    timingSafeEqual(leftBuffer, rightBuffer);
}

function appOrigin(): string {
  if (!env.APP_BASE_URL) throw new Error("APP_BASE_URL is not configured.");
  return new URL(env.APP_BASE_URL).origin;
}

function hasTrustedOrigin(request: FastifyRequest): boolean {
  const origin = request.headers.origin;
  return typeof origin === "string" && origin === appOrigin();
}

export async function getGitHubSessionForRequest(request: FastifyRequest): Promise<GitHubSession | null> {
  const value = cookieValue(request, SESSION_COOKIE);
  return value ? decryptSession(value) : null;
}

function githubApiHeaders(token: string): HeadersInit {
  return {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${token}`,
    "x-github-api-version": "2022-11-28",
  };
}

export async function registerGitHubOAuthRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/agent/github/oauth/start", async (_request, reply) => {
    if (!oauthEnabled()) {
      return reply.code(503).send({
        error: "GITHUB_OAUTH_NOT_CONFIGURED",
        message: "GitHub OAuth settings are not configured on the server.",
      });
    }

    const state = randomBytes(32).toString("base64url");
    const authorizeUrl = new URL("https://github.com/login/oauth/authorize");
    authorizeUrl.searchParams.set("client_id", env.GITHUB_OAUTH_CLIENT_ID!);
    authorizeUrl.searchParams.set(
      "redirect_uri",
      new URL("/api/agent/github/oauth/callback", env.APP_BASE_URL).toString(),
    );
    if (env.GITHUB_AUTH_MODE === "oauth_app") {
      authorizeUrl.searchParams.set("scope", "public_repo");
    }
    authorizeUrl.searchParams.set("state", state);

    reply.header(
      "set-cookie",
      `${STATE_COOKIE}=${state}; ${cookieOptions(STATE_TTL_SECONDS, "/api/agent/github")}`,
    );
    return reply.redirect(authorizeUrl.toString());
  });

  app.get("/api/agent/github/oauth/callback", async (request, reply) => {
    if (!oauthEnabled()) {
      return reply.code(503).send({ error: "GITHUB_OAUTH_NOT_CONFIGURED" });
    }

    const parsed = callbackQuerySchema.safeParse(request.query);
    const expectedState = cookieValue(request, STATE_COOKIE);

    if (
      !parsed.success ||
      !expectedState ||
      !safeEqual(parsed.data.state, expectedState)
    ) {
      reply.header("set-cookie", `${STATE_COOKIE}=; ${cookieOptions(0, "/api/agent/github")}`);
      return reply.code(400).send({
        error: "GITHUB_OAUTH_STATE_INVALID",
        message: "GitHub authorization could not be verified. Please try again.",
      });
    }

    try {
      const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          client_id: env.GITHUB_OAUTH_CLIENT_ID,
          client_secret: env.GITHUB_OAUTH_CLIENT_SECRET,
          code: parsed.data.code,
          redirect_uri: new URL(
            "/api/agent/github/oauth/callback",
            env.APP_BASE_URL,
          ).toString(),
        }),
        signal: AbortSignal.timeout(15000),
      });

      if (!tokenResponse.ok) {
        throw new Error(`GitHub token exchange failed with status ${tokenResponse.status}.`);
      }

      const tokenBody: unknown = await tokenResponse.json();
      const tokenSchema = z.object({
        access_token: z.string().min(1).max(500),
        scope: z.string().optional(),
        expires_in: z.number().int().positive().optional(),
        error: z.string().optional(),
      });

      const tokenParsed = tokenSchema.safeParse(tokenBody);
      if (
        !tokenParsed.success ||
        (env.GITHUB_AUTH_MODE === "oauth_app" &&
          !tokenParsed.data.scope?.split(",").includes("public_repo"))
      ) {
        throw new Error(
          env.GITHUB_AUTH_MODE === "oauth_app"
            ? "GitHub did not grant the required public_repo permission."
            : "GitHub App authorization failed.",
        );
      }

      const userResponse = await fetch("https://api.github.com/user", {
        headers: githubApiHeaders(tokenParsed.data.access_token),
        signal: AbortSignal.timeout(15000),
      });

      if (!userResponse.ok) {
        throw new Error(`GitHub user lookup failed with status ${userResponse.status}.`);
      }

      const userBody: unknown = await userResponse.json();
      const userSchema = z.object({
        id: z.number().int().positive(),
        login: z.string().min(1).max(100),
      });
      const userParsed = userSchema.safeParse(userBody);

      if (!userParsed.success) {
        throw new Error("GitHub returned an invalid user profile.");
      }

      const session: GitHubSession = {
        token: tokenParsed.data.access_token,
        login: userParsed.data.login,
        githubUserId: userParsed.data.id,
        expiresAt: Date.now() + Math.min(
          tokenParsed.data.expires_in ? tokenParsed.data.expires_in * 1000 : SESSION_TTL_SECONDS * 1000,
          SESSION_TTL_SECONDS * 1000,
        ),
        authMode: env.GITHUB_AUTH_MODE,
      };

      reply.header("set-cookie", [
        `${SESSION_COOKIE}=${encryptSession(session)}; ${cookieOptions(SESSION_TTL_SECONDS)}`,
        `${STATE_COOKIE}=; ${cookieOptions(0, "/api/agent/github")}`,
      ]);
      return reply.redirect(new URL("/?github=connected", env.APP_BASE_URL).toString());
    } catch (error) {
      request.log.error({ err: error }, "GitHub OAuth callback failed");
      reply.header("set-cookie", `${STATE_COOKIE}=; ${cookieOptions(0, "/api/agent/github")}`);
      return reply.redirect(new URL("/?github=error", env.APP_BASE_URL).toString());
    }
  });

  app.get("/api/agent/github/session", async (request, reply) => {
    if (!oauthEnabled()) {
      return reply.send({ configured: false, connected: false });
    }

    const session = await getGitHubSessionForRequest(request);
    return reply.send({
      configured: true,
      connected: Boolean(session),
      login: session?.login,
      historyIdentityReady: typeof session?.githubUserId === "number",
      expiresAt: session?.expiresAt,
      authMode: session?.authMode ?? env.GITHUB_AUTH_MODE,
      workflowDispatchEnabled: env.GITHUB_AUTH_MODE === "github_app" && Boolean(session),
    });
  });

  app.post("/api/agent/github/logout", async (request, reply) => {
    if (!hasTrustedOrigin(request)) {
      return reply.code(403).send({
        error: "UNTRUSTED_ORIGIN",
        message: "The request origin could not be verified.",
      });
    }

    reply.header("set-cookie", `${SESSION_COOKIE}=; ${cookieOptions(0)}`);
    return reply.send({ connected: false });
  });
}
