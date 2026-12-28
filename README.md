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
- `POST /api/agent/plan` — create a coding plan; optionally pass a `repository` object with `owner`, `repo`, and `ref` so the planner inspects the repository first. The web workspace uses the returned file suggestions to select up to five matching files automatically
- `POST /api/agent/propose-changes` — generate a review-only change proposal for 1–5 selected files in a public GitHub repository
- `GET /api/agent/github/oauth/start` — begin per-user GitHub OAuth
- `GET /api/agent/github/session` — check GitHub connection status
- `GET /api/agent/runs?limit=30` — list persistent planning history for the connected GitHub account
- `GET /api/agent/runs/:id/events` — read the event timeline for one owned agent run
- `POST /api/agent/github/logout` — clear the current GitHub session
- `POST /api/agent/apply-changes` — apply an approved proposal to a new branch and open a draft PR
- `GET /api/agent/github/repository/:owner/:repo/pulls/:number/checks` — inspect CI/check-run status for a pull request
- `POST /api/agent/github/repository/:owner/:repo/pulls/:number/diagnose` — analyze failed check summaries with the configured model
- `GET /api/agent/github/repository/:owner/:repo/workflows` — list active workflows (GitHub App mode)
- `POST /api/agent/github/repository/:owner/:repo/pulls/:number/dispatch-workflow` — explicitly dispatch an active workflow on an agent-created draft PR branch (GitHub App mode)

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
blob SHAs. The user can review the proposal and explicitly approve it. With GitHub OAuth
configured, the apply endpoint rechecks the original blob SHAs, creates a separate branch,
and opens a draft pull request. It never commits directly to the selected base branch.


### GitHub authorization setup

The default `oauth_app` mode preserves the current public-repository workflow:

1. Create a GitHub OAuth App in GitHub Developer Settings.
2. Set the callback URL to `https://YOUR_APP_HOST/api/agent/github/oauth/callback`.
3. Configure these server environment variables:
   - `GITHUB_OAUTH_CLIENT_ID`
   - `GITHUB_OAUTH_CLIENT_SECRET`
   - `GITHUB_SESSION_SECRET` (at least 32 characters of random secret material)
   - `APP_BASE_URL` (the public HTTPS app origin)
4. Route `/api` through the same public origin as the web app so the HttpOnly session
   cookie is sent to the API. The OAuth app requests only the `public_repo` scope.
5. Keep `GITHUB_AUTH_MODE=oauth_app` and redeploy the server and web app.

To enable on-demand execution of existing workflows, use a GitHub App instead:

1. Create a GitHub App and set its callback URL to the same `/api/agent/github/oauth/callback` URL.
2. Enable user authorization for the app and install it on the repositories you intend to use.
3. Grant repository permissions: **Contents: read/write**, **Pull requests: read/write**, **Actions: read/write**, **Checks: read**, and **Commit statuses: read**. Metadata read is granted automatically.
4. Set `GITHUB_AUTH_MODE=github_app`; use the GitHub App Client ID and Client Secret in the existing `GITHUB_OAUTH_CLIENT_ID` and `GITHUB_OAUTH_CLIENT_SECRET` variables.
5. Reconnect GitHub so the user-to-server token receives the app's configured permissions. The app must also be installed on each target repository.

GitHub App mode omits OAuth scopes and relies on the app's fine-grained permissions and repository installation. It does not broaden the existing OAuth App token. The workflow dispatcher lists active workflows and can dispatch only against an open draft PR authored by the connected account, with an `agent/independent-ai-` head branch in the same repository. A user must confirm each dispatch. The target workflow must support `workflow_dispatch`; the API server never executes its commands itself.

### Persistent agent history (optional PostgreSQL)

Set `DATABASE_URL` to a PostgreSQL connection string and optionally tune `DATABASE_POOL_MAX` (1–20). Then run the schema migration from the repository root:

\`\`\`bash
npm run db:migrate --workspace @independent-ai/server
\`\`\`

Planning history is saved only when all three conditions hold: PostgreSQL is configured and migrated, the user is connected to GitHub, and the session contains the stable numeric GitHub account ID. Existing encrypted sessions created before this update remain valid for repository features, but users must reconnect GitHub once to enable account-bound history. The API stores the task, repository reference, plan summary, status, and bounded lifecycle events; it never stores GitHub access tokens or provider keys. Each GitHub account retains its latest 100 planning records. If storage is unavailable, planning remains usable and its response reports `history.saved: false`; history endpoints return an explicit unavailable response instead of pretending data was saved.

The OAuth access token is stored in an encrypted, HttpOnly, Secure, SameSite=Lax cookie
with an eight-hour application session. It is not written to the database or logged.
The session encryption key must remain private and stable across server restarts.
This initial implementation supports public repositories only; private repository access
is intentionally not requested.

The apply endpoint requires a connected GitHub session and a same-origin request. It
checks every original blob SHA to reject stale proposals, preserves regular-file modes,
creates a unique branch and commit, then opens a draft pull request. It does not merge the
PR or run repository commands. The workspace automatically polls GitHub check runs and combined commit
status while validation is pending, then stops polling when checks pass or fail. This reads existing
GitHub checks; it does not execute arbitrary commands on the API server. If no check run or commit status appears within five minutes of PR creation, the workspace stops polling and reports that no CI result was found. This is not treated as a successful verification. Repositories without a configured workflow must add and enable their own GitHub Actions workflow; the agent does not inject or execute arbitrary workflow commands. If checks fail, the workspace can ask the model to analyze the available failed-check summaries and propose next actions. The diagnosis is evidence-limited and is not a substitute for reviewing the full workflow logs. From the diagnosis panel, the user can ask the agent to generate a follow-up proposal using the failed-check findings and the currently selected files; that proposal still requires explicit review and approval. Review the PR before merging.

## Code execution and verification

The API server never runs commands from a connected repository. Approved code changes are submitted through a draft pull request, and the target repository's existing GitHub Actions workflows may run from that pull request.

The CI workflow in this repository uses GitHub-hosted runners with a 10-minute job timeout, read-only `contents` permission, no persisted checkout credentials, and dependency installation with lifecycle scripts disabled. The verifier reads GitHub check runs and commit statuses; it does not claim success when no check result exists.

A dedicated on-demand runner for arbitrary commands is not enabled. In GitHub App mode, the app can dispatch an existing repository workflow on an agent-created draft PR after explicit confirmation. The repository author controls the workflow contents; use this only for repositories and workflows you trust. The API server does not execute repository commands itself.

## Planned architecture

- Coding-agent workflow: inspect, plan, edit, test, debug, report
- Browser-local chat history (up to 100 messages) and server-side account-bound planning history (up to 100 runs when PostgreSQL is configured); detailed execution logs and cross-device chat synchronization are not enabled
- Persistent projects and server-side agent execution history
- Sandboxed command execution; never execute untrusted code in the API process
- Explicit approval for destructive or externally visible actions

## Security

Treat repositories and uploaded files as untrusted input. Keep provider keys and OAuth
client secrets on the server. Keep the session encryption key private. Repository writes
are limited to explicitly approved proposals on a new branch; do not execute untrusted
repository commands in the API process. Sandboxed command execution is still required
before enabling autonomous test and debug loops.
