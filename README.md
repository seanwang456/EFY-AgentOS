# EFY Agent OS

EFY Agent OS is a local-first operating layer for AI agents: a browser workspace, API server, runtime process manager, memory system, scheduler, file workspace, skill catalog, MCP bridge, and sandbox policy in one TypeScript monorepo.

It is built for people who want an agent environment they can own: sessions live in your database, files stay in your workspace, tools are governed by explicit policy, and the runtime can be inspected instead of treated as a black box.

## Why EFY

Most agent apps optimize for a single chat box. EFY Agent OS treats agents as long-running local workers with real state, permissions, tools, memories, and scheduled jobs.

- **Local-first by default**: run the web app, API, database, scheduler, and runtime on your own machine.
- **Real workspace state**: conversations, messages, files, tasks, memories, and audit logs persist in PostgreSQL and the local filesystem.
- **Multi-user foundations**: tenants, users, invitations, workspace roles, and admin controls are first-class.
- **Tool governance**: runtime tools, skills, MCP servers, and bash execution pass through explicit allowlists and policy layers.
- **Agent-native resources**: tasks, calendar items, and memories can be represented as `.efy` resource files inside the workspace.

## What You Can Build With It

EFY Agent OS is useful as a foundation for:

- A private local agent workspace for coding, research, and operations
- A multi-user internal agent platform
- A Pi-compatible runtime control plane
- A memory-enabled assistant with scheduled work
- A sandboxed agent environment with MCP tool access
- A reference implementation for local-first agent infrastructure

## Core Features

### Agent Workspaces

Create and resume conversations tied to a real workspace directory. Messages, runtime events, session metadata, and process state are persisted so work can be inspected, restored, archived, or continued.

### Files And Shared Folders

Upload, preview, download, delete, restore, and scan files in local workspaces. Tenant-level shared and collaborative folders let multiple users work from a common filesystem surface while preserving permissions.

### Skills

Manage system and workspace skills, toggle them per workspace, publish them to a tenant catalog, and install them into target workspaces. Tool permissions are validated against runtime policy.

### Memory

Store workspace and personal memories, synthesize agent context, and support cross-session search. EFY keeps raw data and derived summaries separate so memory remains inspectable.

### Scheduling

Create recurring or one-time tasks that run through the same conversation path as a user-triggered agent session. Task execution history, prompts, results, and failures are recorded.

### MCP Bridge

Configure tenant-scoped MCP servers, inspect available tools, choose explicit tool allowlists, and forward calls through the EFY API boundary.

### Runtime And Sandbox Controls

Inspect runtime health, process state, active sessions, allowed tools, Pi runtime configuration, and bash policy settings. EFY includes a Pi extension layer for command auditing and policy enforcement.

## Architecture

```text
Browser UI
  -> Local API service
    -> PostgreSQL + Prisma
    -> Redis + BullMQ scheduler
    -> Local filesystem workspaces
    -> Pi-compatible runtime process
      -> EFY extensions
      -> Skills, MCP tools, memory, resources, bash policy
```

## Tech Stack

- TypeScript monorepo with pnpm workspaces
- React, Vite, Tailwind, TanStack Query
- NestJS with Fastify
- PostgreSQL, Prisma
- Redis, BullMQ
- Pi-compatible runtime adapter and extensions

## Quick Start

### Prerequisites

- Node.js 20+
- pnpm 10+
- Docker Desktop or another Docker-compatible runtime
- A Pi-compatible CLI available as `pi`, or set `EFY_PI_BIN`

### Run Locally

```bash
pnpm install
cp .env.example .env.local
pnpm docker:up
pnpm db:generate
pnpm db:migrate
pnpm --filter @efy/api run init-tenant
pnpm dev
```

Open:

- Web: `http://localhost:3000`
- API health: `http://localhost:3001/api/health`

The bootstrap admin account is configured in `.env.example`. Change the password and rotate all secrets before exposing the app beyond local development.

## Common Commands

```bash
pnpm dev              # API + scheduler + web
pnpm dev:api          # API only
pnpm dev:scheduler    # scheduler only
pnpm dev:web          # web only
pnpm build
pnpm lint
pnpm typecheck
pnpm docker:up
pnpm docker:down
```

## Repository Layout

```text
apps/api              NestJS API, modules, extension endpoints, scheduler worker
apps/web              React web application
packages/db           Prisma schema, migrations, and client export
packages/pi-runtime   Runtime process manager, RPC utilities, extensions
packages/shared       Shared types, constants, and validation helpers
packages/storage      Filesystem utilities, path guards, trash helpers
```

## Security Model

EFY Agent OS runs local agents with access to files and tools, so treat configuration as security-sensitive:

- Rotate `EFY_COOKIE_SECRET`, `EFY_EXTENSION_SECRET`, and `EFY_DATA_ENCRYPTION_KEY`.
- Restrict `ALLOWED_ORIGINS` in non-local deployments.
- Review runtime tool allowlists before enabling write, edit, or bash tools.
- Configure MCP server env vars intentionally; EFY does not inherit all process env vars into MCP processes.
- Keep workspace roots narrow and avoid pointing agents at broad home or system directories.

## Project Status

This is an early open-source export of EFY Agent OS. The core application is functional, but public documentation, packaging, and contributor workflows are still being shaped.

## License

MIT
