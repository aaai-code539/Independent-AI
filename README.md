# Independent AI

Chat-first independent AI assistant focused on autonomous coding agents.

## Product direction

- Chat-first interface
- API-based model providers behind server-side adapters
- Coding-agent workflow: inspect, plan, edit, test, debug, report
- Persistent conversations, projects, and agent execution history
- Sandboxed command execution; never execute untrusted code in the API process

## Architecture

- `apps/web`: chat client
- `server`: API, orchestration, model adapters, tools, memory
- `packages/shared`: shared contracts and schemas
- `migrations`: database schema changes

## Development status

Initial repository scaffold. No provider credentials or production execution sandbox are configured yet.

## Security

Keep API keys on the server. Treat repositories and uploaded files as untrusted input. Require explicit approval for destructive or externally visible actions.
