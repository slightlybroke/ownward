# Ownward

**Build it. Trust it. Own it.**

Ownward is a voice-first AI technical partner for everyone building software with AI coding agents. It helps you understand, verify, and confidently own what you are building — without needing to become a software engineer.

---

## What Ownward does

AI has made software creation accessible. Ownward makes software *ownership* accessible.

Ownward works alongside your existing AI coding agent. It is not another code editor, IDE, or generic chatbot. It is an independent agentic orchestration, software intelligence, and verification platform that keeps you informed and in control as your software evolves.

**You can:**

- Describe your application, business goals, and expectations through natural voice conversation.
- Discover what your software currently does, what is missing, and what has not been verified.
- Generate clear, testable feature-development tasks backed by reference implementations and automated tests.
- Delegate approved tasks to a supported AI coding agent.
- Independently verify what the agent built — using real execution evidence, not the agent's own assessment.
- Ask questions about implementation decisions, performance, and risk.
- Understand what it would take to deploy your application safely.

---

## Who it is for

Ownward is designed for:

- Non-technical founders building products with AI coding agents.
- Independent builders and solo entrepreneurs.
- Small teams where technical oversight is limited.
- Anyone creating software who wants confidence in what they own.

---

## Target experience

1. Install and open Ownward.
2. Connect an AI intelligence provider using your own API credentials.
3. Select a local project directory.
4. Describe your application through voice or text — your goals, users, and expectations.
5. Let Ownward inspect the repository and understand what already exists.
6. Discover capabilities that exist, are missing, or have not been verified.
7. Receive understandable explanations and actionable recommendations.
8. Generate realistic development tasks with clear requirements and automated tests.
9. Delegate approved tasks to a supported coding agent.
10. Verify the agent's implementation independently.
11. Understand deployment requirements and unresolved production risks.
12. Deploy with guidance and explicit approval at every step.
13. Continue verifying as your software evolves.

---

## Architecture

Ownward is a local-first, desktop-first application.

```
┌─────────────────────────────────────────────────────────────────┐
│  Ownward Desktop Application (Electron + React + TypeScript)    │
│                                                                 │
│  ┌─────────────┐  ┌──────────────┐  ┌─────────────────────┐   │
│  │  Voice UI   │  │  Project     │  │  Verification       │   │
│  │  & Chat     │  │  Intelligence│  │  Dashboard          │   │
│  └─────────────┘  └──────────────┘  └─────────────────────┘   │
│                                                                 │
│  ───────────────── Secure IPC boundary ─────────────────────── │
│                                                                 │
│  ┌─────────────┐  ┌──────────────┐  ┌─────────────────────┐   │
│  │  Core       │  │  Task        │  │  Harbor             │   │
│  │  Engine     │  │  Factory     │  │  Integration        │   │
│  └─────────────┘  └──────────────┘  └─────────────────────┘   │
│                                                                 │
│  ┌─────────────────────────┐  ┌─────────────────────────────┐ │
│  │  Intelligence Providers │  │  Coding Agent Gateway       │ │
│  │  (BYOK: Anthropic,      │  │  (Detection, delegation,    │ │
│  │  Gemini, OpenAI, ...)   │  │  verification)              │ │
│  └─────────────────────────┘  └─────────────────────────────┘ │
└─────────────────────────────────────────────────────────────────┘
              │                              │
   ┌──────────┴──────────┐      ┌───────────┴───────────┐
   │  Local filesystem   │      │  Docker (isolated      │
   │  (project repos)    │      │  task execution)       │
   └─────────────────────┘      └───────────────────────┘
```

### Monorepo packages

| Package | Purpose |
|---|---|
| `apps/app` | Electron desktop application (main, preload, renderer) |
| `packages/core` | Shared intelligence engine, project context, voice abstraction |
| `packages/task-factory` | Coding Task Factory pipeline (shared by app and CLI) |
| `packages/harbor` | Harbor v0.25.x task package generation and validation |
| `packages/providers` | Intelligence provider implementations (Anthropic, Gemini, ...) |
| `packages/ui` | Shared design system components and brand tokens |
| `tools/cli` | CLI entrypoint for the Task Factory pipeline |

### Key design decisions

- **BYOK (Bring Your Own Key):** Ownward does not store or proxy your API credentials. You connect your own AI provider directly.
- **Local-first:** Project context, task history, and evidence are stored locally using SQLite. No mandatory cloud database.
- **Secure IPC:** The renderer process runs fully sandboxed. All system access is mediated through a narrow, validated IPC surface.
- **Provider-agnostic:** Intelligence providers are pluggable. Ownward does not depend permanently on a single foundation model.
- **Independent verification:** Task validation executes in isolated Docker containers. The verifier result is evidence, not assumption.
- **Shared engine:** The CLI and desktop application use the same task-factory engine. There is no separate implementation.

---

## Privacy and security

Ownward processes your source code locally. When you connect an AI intelligence provider, relevant code and context is sent to that provider's API in accordance with their data policies.

Ownward will clearly disclose what information is sent externally before any transmission occurs.

Credentials are stored using OS-backed secure storage. They are never written to plaintext project files or included in logs.

---

## Development setup

### Prerequisites

- Node.js 20 or later
- pnpm 9 or later: `npm install -g pnpm`
- Docker (required for Harbor task execution)
- Python 3.x with pip (required for Harbor CLI): `pip install "harbor==0.25.*"`
- Git

### Install dependencies

```bash
pnpm install
```

### Run the desktop application

```bash
pnpm dev
```

### Build

```bash
pnpm build
```

### Run the Task Factory CLI

```bash
pnpm --filter @ownward/cli dev task-factory \
  --repo /path/to/repository \
  --commit <40-char-sha> \
  --output ./tasks
```

### Type checking

```bash
pnpm typecheck
```

### Linting

```bash
pnpm lint
```

### Tests

```bash
pnpm test
```

---

## Contributing

See [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md) for contribution guidelines.

Ownward uses a pnpm workspace monorepo. Each package is independently testable. Contributions to the task-factory and harbor integration packages should include validation evidence.

---

## License

License to be determined. See individual package files for details.
