# Ownward

**Build it. Trust it. Own it.**

Ownward is a voice-first software ownership platform and automated Coding Task Factory for people who build software with AI.

---

## The Problem It Solves

AI-assisted builders can generate code quickly, but often inherit repositories they cannot easily inspect, explain, or independently verify. Ownward bridges that gap by turning any existing project into a structured ownership workflow—separating verified repository facts from assumptions, and validating every AI-generated change in isolated Docker sandboxes.

---

## Key Features & Capabilities

- **Project-First Onboarding:** Select an existing local repository (native folder picker or drag-and-drop) with persisted recent projects.
- **Voice-First Project Story:** Capture your product vision with a live Web Audio API (`AnalyserNode`) waveform, guided questions (*What are you building? Who is it for? What must never break?*), editable transcripts, and text fallback.
- **Truthful Repository Assessment (`Understand`):** Distinguishes verified repository facts, executed checks, user-stated intent, and unverified areas.
- **Guided Coding Task Factory (`Improve`):** Discovers missing capabilities, generates independent black-box tests and reference implementations in isolated git worktrees, and surfaces cost, permissions, and approval controls upfront.
- **Independent Docker Verification (`Verify`):** Packages tasks for **Harbor v0.25.x** and runs `harbor lint`, `nop` (baseline), and `oracle` (reference patch) checks inside Docker.
- **Launch Readiness (`Launch`):** Summarizes verified vs. unverified functionality and exports a Software Ownership Report.
- **BYOK & Local Agent Support (`Settings & Connections`):** Connect your own Gemini API key (Free Tier supported) or local coding-agent adapters (`gemini-cli`, `agy`).

---

## How It Works

1. **Repository Intelligence (`packages/task-factory`):** Indexes source files, test files, and capability inventory at a pinned commit SHA.
2. **Evidence-Based Discovery & Novelty Gate:** Rejects capabilities already present in the baseline before spending generation budget.
3. **Isolated Test & Implementation Workspaces (`packages/agents`):** Runs `test_authoring` and `reference_implementation` in separate disposable git worktrees.
4. **Harbor Packaging & Docker Validation (`packages/harbor`):** Writes `instruction.md`, `task.toml`, `environment/Dockerfile`, `solution/`, and `tests/`, then verifies `nop = 0.0` and `oracle = 1.0` in Docker.

---

## Requirements

- **Node.js** `>= 20` and **pnpm** `>= 9`
- **Git**
- **Docker Desktop** (Linux containers) for isolated baseline checks and Harbor validation
- **Harbor CLI** (`0.25.x`) for container-based task verification
- **AI Provider (optional for UI exploration, required for live generation):** A Gemini API key or an authenticated local coding agent (`gemini-cli` or `agy`)

---

## Getting Started

```bash
git clone https://github.com/shubham/Ownward.git
cd Ownward
pnpm install
```

### Verify & Build

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm build:cli
```

### Run Desktop App

```bash
pnpm --filter @ownward/app dev
```

### Run CLI

```bash
node tools/cli/dist/index.js --help
node tools/cli/dist/index.js harbor doctor
```

---

## Connecting Your AI Provider

- **Desktop App:** Open **Settings & Connections** to add your Gemini API key (stored locally via Electron safeStorage / credential store) and select Free Tier or standard models.
- **CLI:** Set `GEMINI_API_KEY` in your environment (or `.local/.env` with `--load-dotenv`), or use `--execution-backend agent --agent <gemini-cli|agy>`.

---

## Security, Privacy & Limitations

- **Untrusted Code Execution:** Generated tests and reference patches are executed only inside isolated Docker containers—never directly on the host.
- **Workspace Isolation:** Coding-agent adapters operate in disposable git worktrees with explicit path scopes.
- **Local-First Credentials:** API keys are never committed or transmitted anywhere except to your configured provider.
- **Known Limitations:** Live AI generation requires an active provider key or authenticated local agent; without one, Ownward's assessment and verification views operate in read-only / cached inspection mode.

---

## Contributing

See [CONTRIBUTING.md](docs/CONTRIBUTING.md) for workspace layout (`apps/app`, `packages/*`, `tools/cli`) and development guidelines.

---

## License

MIT License — see [LICENSE.txt](LICENSE.txt).
