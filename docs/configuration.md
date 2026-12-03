# Configuration

[← Back to README](../README.md)

## Bring Your Own Key (BYOK)

- **Desktop App:** Open **Settings & Connections** to save your Gemini API key (stored via Electron `safeStorage`).
- **CLI:** Set `GEMINI_API_KEY` in your environment, or pass `--load-dotenv` to read `.local/.env`.

## Execution Backends

- **Direct Provider (`--execution-backend direct`):** Calls the Gemini API directly using workload-specific model routing (`--model`, `--test-model`, `--impl-model`, `--fallback-model`, `--free-tier-only`).
- **Coding Agent (`--execution-backend agent`):** Delegates isolated worktree stages to `gemini-cli` or `agy` (`--agent agy --model gemini-4-hydrogen-medium`).

## Intelligence Modes

| Mode | Reasoning Effort | Max Repairs | Use Case |
| :--- | :--- | :--- | :--- |
| `quick` | Low | 1 | Fast prototyping, skips advisory critical review |
| `balanced` | Medium (High for code) | 2 | Default for production task generation |
| `thorough` | High / XHigh | 3 | Complex multi-file features |

## Budget & Campaign Controls

- `--max-requests <n>`: Caps outbound API requests per run.
- `--max-cost <usd>`: Optional cumulative estimated cost ceiling.
- `--campaign-dir <path>`: Shared directory for `campaign-ledger.json` and `active.lock` to prevent concurrent runs from exceeding quotas.
