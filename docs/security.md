# Security & Privacy

[← Back to README](../README.md)

## Local-First Behavior

- Ownward runs locally on your machine. No repository source code or credentials are sent to any Ownward-hosted backend.
- External data transmission occurs **only** when you explicitly invoke an AI provider (Gemini API) or authenticated coding agent (`gemini-cli` / `agy`).

## Credential Storage

- **Desktop App:** API keys are stored locally using Electron's `safeStorage` encryption.
- **CLI:** Reads `GEMINI_API_KEY` from the process environment or `.local/.env` (only when `--load-dotenv` is explicitly passed).
- Secret redaction (`redactSecrets`) strips bearer tokens and API keys from persisted Harbor logs and CLI output.

## Sandbox & Approval Boundaries

- **Untrusted Code Execution:** Generated tests and reference patches are executed **only** inside isolated Docker containers (`network_mode = "no-network"`). Ownward refuses to run untrusted generated tests on the host if Docker is unavailable.
- **Worktree Isolation:** Coding-agent adapters (`gemini-cli`, `agy`) run in disposable `git worktree` checkouts with explicit path scopes and session-only permissions (`--mode=accept-edits`, `toolPermission: "request-review"`, `--sandbox`).
- **Explicit Authorization:** The **Improve** workflow requires explicit user approval before running generation, surfacing estimated cost, permissions, and external data transmission upfront.
