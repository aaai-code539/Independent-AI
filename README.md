# Independent AI

Chat-first independent AI assistant focused on autonomous coding agents.

## Current implementation

- Responsive React + TypeScript chat interface in `apps/web`
- Fastify + TypeScript API in `server`
- OpenAI-compatible server-side model adapter with SSE streaming
- Zod request and environment validation
- API keys stay on the server and are never sent to the browser

## Run locally

Requirements: Node.js 20+ and npm.

1. Install dependencies from the repository root:

   ```bash
   npm install
   ```

2. Copy `server/.env.example` to `server/.env` and set `MODEL_API_KEY`.
   Choose a model supported by the provider in `MODEL_NAME`.

3. Start the API in one terminal:

   ```bash
   npm run dev
   ```

4. Start the web client in another terminal:

   ```bash
   npm run dev:web
   ```

5. Open `http://localhost:5173`.

The Vite development server proxies `/api` requests to the API at
`http://localhost:3001`. Keep real credentials out of Git.

## API

- `GET /health` — API process health
- `POST /api/chat` — streamed chat completion (SSE)
- `GET /api/agent/repository/:owner/:repo/tree?ref=main` — list files in a public GitHub repository
- `GET /api/agent/repository/:owner/:repo/file?path=src/index.ts&ref=main` — read one public repository file
- `POST /api/agent/plan` — create a coding plan; optionally pass a `repository` object with `owner`, `repo`, and `ref` so the planner inspects the repository first
- `POST /api/agent/propose-changes` — generate a review-only change proposal for 1–5 selected files in a public GitHub repository

Example request:

```json
{
  "messages": [
    { "role": "user", "content": "안녕" }
  ]
}
```

Repository inspection currently supports public GitHub repositories only. Private repository access
will require per-user GitHub authorization; do not add a shared personal access token to the server.

Example planning request:

```json
{
  "task": "Find the cause of the failing login flow and propose a fix",
  "repository": {
    "owner": "octocat",
    "repo": "example",
    "ref": "main"
  }
}
```

The planner reads the file tree and a small set of likely entry files (such as README and
package manifests). The change-proposal endpoint accepts a task, repository, and 1–5 existing
file paths, then returns proposed replacement contents alongside the original contents and
blob SHAs. It enforces per-file and total context limits. This is a preview only: it does not
write to GitHub, create a branch, or execute commands. Review and approval plus per-user GitHub
write authorization must be implemented before applying changes.

## Planned architecture

- Coding-agent workflow: inspect, plan, edit, test, debug, report
- Persistent conversations, projects, and agent execution history
- Sandboxed command execution; never execute untrusted code in the API process
- Explicit approval for destructive or externally visible actions

## Security

Treat repositories and uploaded files as untrusted input. Keep provider keys on
the server. Apply narrow tool permissions and isolate code execution from the API
process before enabling autonomous repository changes.
