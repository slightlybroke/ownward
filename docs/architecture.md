# Architecture

[← Back to README](../README.md)

Ownward is structured as a pnpm monorepo separating the Electron desktop UI, core intelligence/ledger engine, provider adapters, coding-agent gateway, Task Factory pipeline, and Harbor verifier.

## System Overview

```mermaid
flowchart TB
  UI["Electron Desktop App (@ownward/app)"] -->|"Typed IPC Bridge"| Main["Main Process & Services"]
  CLI["Ownward CLI (@ownward/cli)"] --> TF["Task Factory (@ownward/task-factory)"]
  Main --> TF
  TF --> Core["Core Engine (@ownward/core)\nBudget, Ledger, Modes, Routing"]
  TF --> Providers["Provider Adapters (@ownward/providers)\nGemini BYOK"]
  TF --> Agents["Agent Gateway (@ownward/agents)\ngemini-cli / agy + Git Worktrees"]
  TF --> Harbor["Harbor Integration (@ownward/harbor)\nPackaging + Lint + Run"]
  Harbor --> Docker["Docker Desktop (Linux)\nnop / oracle Verification"]
```

## Workspace Packages

| Package | Purpose |
| :--- | :--- |
| `apps/app` | Electron desktop application (React + Tailwind + typed IPC + Electron `safeStorage` credentials). |
| `packages/core` | Mode profiles (`quick`, `balanced`, `thorough`), `ExecutionBudgetTracker`, `DurableCampaignLedger`, and cross-process campaign locking. |
| `packages/providers` | Gemini API adapter, Free Tier model discovery, and normalized error handling. |
| `packages/agents` | `CodingAgentRegistry`, `GeminiCliAdapter`, `AgyCliAdapter`, and disposable `git worktree` isolation. |
| `packages/task-factory` | Repository intelligence, novelty gate, independent test/implementation orchestration, bounded repair, and Harbor packaging. |
| `packages/harbor` | Harbor v0.25.x task writer (`instruction.md`, `task.toml`, `Dockerfile`, `solve.sh`, `test.sh`) and validator. |
| `tools/cli` | CLI for `harbor`, `provider`, `models`, `agents`, and `task-factory`. |
