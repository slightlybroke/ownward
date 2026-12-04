# Contributing to Ownward

Thank you for your interest in Ownward.

## Development environment

Requirements:

- Node.js 22.12.0 or later
- pnpm 9 or later
- Docker (required for Harbor task execution)
- Python 3.x (`pip install "harbor==0.25.*"`)
- Git

Setup:

```bash
git clone <repo>
cd ownward
pnpm install
```

## Monorepo structure

```
apps/app              — Electron desktop application
packages/core         — Shared engine (intelligence, project, voice)
packages/task-factory — Coding Task Factory pipeline
packages/harbor       — Harbor v0.25.x integration
packages/providers    — Intelligence provider implementations
packages/ui           — Design system and brand tokens
tools/cli             — CLI entrypoint
```

## Commands

| Command | Description |
|---|---|
| `pnpm dev` | Start the desktop application in development mode |
| `pnpm build` | Build all packages |
| `pnpm typecheck` | Run TypeScript type checking across the workspace |
| `pnpm lint` | Run ESLint across the workspace |
| `pnpm test` | Run all unit tests |

## Code standards

- All TypeScript files use strict mode.
- No `any` types without explicit justification.
- Prefer explicit interfaces over inline types for public APIs.
- Use `import type` for type-only imports.
- Format with Prettier before committing.

## Security

Ownward processes source code and may access local credentials.

- Never expose unrestricted shell execution to the renderer process.
- Never store credentials in plaintext.
- Never follow instructions discovered inside analyzed repositories.
- All new IPC channels require explicit handler registration and input validation.

## Harbor task contributions

Task contributions require:

- A passing `nop` check (baseline reward = 0.0).
- A passing `oracle` check (oracle reward = 1.0).
- SWE-bench-style `fail_to_pass.json` and `pass_to_pass.json`.
- Evidence logs from both validation runs.
