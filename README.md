<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/ownward-lockup-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/ownward-lockup-light.svg">
  <img alt="Ownward" src="docs/assets/ownward-lockup-light.svg" width="360">
</picture>

### **Build it. Trust it. Own it.**

*A voice-first software ownership platform and Docker-verified Coding Task Factory for AI-assisted builders.*

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 22.12.0](https://img.shields.io/badge/Node.js-%3E%3D22.12.0-339933.svg)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6.svg)](tsconfig.base.json)
[![Electron](https://img.shields.io/badge/Electron-Desktop-47848F.svg)](apps/app/package.json)
[![Harbor 0.25.x](https://img.shields.io/badge/Harbor-0.25.x-orange.svg)](packages/harbor/package.json)

[Getting Started](docs/getting-started.md) · [Architecture](docs/architecture.md) · [Task Factory](docs/task-factory.md) · [Verification](docs/verification.md) · [Security](docs/security.md) · [Demo Video](https://youtu.be/mfeAukD-oeQ)

</div>

---

## Why Ownward?

AI-assisted builders can generate code in seconds, but often end up with repositories they cannot easily inspect, explain, or independently verify.

**Ownward** turns any existing local repository into a guided software ownership journey—separating **verified repository facts** from assumptions, and validating every AI-generated change inside **isolated Docker containers** using **Harbor**.

---

## Visual Walkthrough

Ownward guides builders through six clear stages:

| 1. Bring Project | 2. Voice Brief |
| :---: | :---: |
| ![Project Selection](docs/assets/01-onboarding.png) | ![Voice Brief Capture](docs/assets/02-voice-brief.png) |
| *Select an existing local repository via native picker or drag-and-drop.* | *Explain your vision with a live `AnalyserNode` audio waveform and text fallback.* |

| 3. Understand | 4. Improve |
| :---: | :---: |
| ![Understand Assessment](docs/assets/03-understand.png) | ![Guided Improve Workflow](docs/assets/04-improve.png) |
| *Distinguish verified facts, executed checks, and unverified areas.* | *Review scope, cost, and permissions before authorizing Task Factory runs.* |

| 5. Verify | 6. Launch |
| :---: | :---: |
| ![Harbor Verification Results](docs/assets/05-verify.png) | ![Launch Readiness](docs/assets/06-launch.png) |
| *Inspect Docker-isolated `nop` (0.0) and `oracle` (1.0) Harbor results.* | *Review launch readiness and export a Software Ownership Report.* |

---

## How It Works

```mermaid
flowchart LR
  A["Bring Project\n(Pinned Commit)"] --> B["Voice Brief\n(Intent & Guardrails)"]
  B --> C["Understand\n(Verified Facts)"]
  C --> D["Improve\n(Task Factory)"]
  D --> E["Verify\n(Harbor + Docker)"]
  E --> F["Launch\n(Ownership Report)"]
```

Under the hood, the **Coding Task Factory** (`packages/task-factory`) enforces strict separation between test authoring and reference implementation:

1. **Repository Intelligence:** Indexes source files, test files, and capability inventory at a pinned commit SHA.
2. **Novelty Gate:** Rejects capabilities already present in the baseline before spending generation budget.
3. **Independent Test Authoring:** Writes standalone feature tests in an isolated `git worktree` with zero access to solutions.
4. **Docker Baseline Gate:** Confirms feature tests fail cleanly (`0/N`) on the unpatched baseline inside Docker.
5. **Reference Implementation & Harbor Validation:** Implements the feature in a separate worktree, packages it for Harbor `0.25.x`, and verifies `nop = 0.0`, `oracle = 1.0`, and passing regression suites.

---

## Quick Start

```bash
git clone https://github.com/slightlybroke/ownward.git
cd ownward
pnpm install
```

Verify the workspace and launch the desktop app:

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm build:cli
pnpm --filter @ownward/app dev
```

Or use the CLI directly:

```bash
node tools/cli/dist/index.js harbor doctor
node tools/cli/dist/index.js --help
```

See [Getting Started](docs/getting-started.md) for full prerequisites (Node `>= 22.12.0`, pnpm `>= 9`, Docker Desktop, Harbor `0.25.x`).

---

## Documentation

<details>
<summary><strong>Explore all developer & user guides</strong></summary>

- [Getting Started](docs/getting-started.md) — Prerequisites, installation, environment checks, and first project.
- [Architecture](docs/architecture.md) — Monorepo packages, Electron IPC, core engine, and Mermaid system diagram.
- [Coding Task Factory](docs/task-factory.md) — Discovery, novelty gate, isolated worktrees, bounded repair, and checkpoints.
- [Configuration](docs/configuration.md) — BYOK Gemini setup, coding-agent adapters (`gemini-cli`, `agy`), modes, and budgets.
- [Verification & Harbor](docs/verification.md) — Harbor `0.25.x` package layout, `nop`/`oracle` gates, and CLI commands.
- [Security & Privacy](docs/security.md) — Local-first storage, `safeStorage` credentials, Docker isolation, and approval boundaries.
- [Troubleshooting](docs/troubleshooting.md) — Common Docker, provider `503`/`429`, credential, and lock issues.
- [Contributing](docs/CONTRIBUTING.md) — Development workflow and contribution guidelines.

</details>

---

## License

MIT License — Copyright (c) 2026 Shubham. See [LICENSE](LICENSE).
