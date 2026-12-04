# Getting Started

[← Back to README](../README.md)

## Prerequisites

- **Node.js** `>= 22.12.0`
- **pnpm** `>= 9`
- **Git**
- **Docker Desktop** (Linux containers) — required for isolated baseline checks and Harbor verification
- **Harbor CLI** (`0.25.x`) — required for `harbor lint` and `harbor run`
- **AI Provider (optional for UI exploration, required for live generation):**
  - A Gemini API key (Free Tier supported), **or**
  - An authenticated local coding agent (`gemini-cli` or `agy`)

## Installation

```bash
git clone https://github.com/shubham/Ownward.git
cd Ownward
pnpm install
```

## Verify Your Environment

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm build:cli
```

Check Docker and Harbor readiness via the CLI:

```bash
node tools/cli/dist/index.js harbor doctor
```

## Run the Desktop App

```bash
pnpm --filter @ownward/app dev
```

1. **My Projects:** Select an existing local Git repository (via folder picker or drag-and-drop).
2. **Voice Brief:** Answer the guided questions using the microphone (with live `AnalyserNode` waveform) or text fallback.
3. **Understand:** Review verified repository facts vs. unverified areas.
4. **Improve:** Configure scope and explicit approval to run the Coding Task Factory.
5. **Verify:** Inspect `nop` (`0.0`) and `oracle` (`1.0`) Harbor results.
6. **Launch:** Review the launch checklist and export your Software Ownership Report.
