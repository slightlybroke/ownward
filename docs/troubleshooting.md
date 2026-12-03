# Troubleshooting

[← Back to README](../README.md)

## Docker Daemon Unavailable
- **Symptom:** `Docker daemon is unavailable; refusing to execute untrusted generated tests on host.`
- **Fix:** Start **Docker Desktop** (Linux containers) and verify with `docker info` and `node tools/cli/dist/index.js harbor doctor`.

## Provider HTTP 503 / 429
- **Symptom:** `paused_provider_unavailable` or `rate_limited`.
- **Fix:** Ownward automatically saves checkpoints before pausing. Wait for the provider cooldown and resume with `--resume --run-id <id>`, or switch to `--execution-backend agent --agent agy`.

## `No Gemini credential found`
- **Symptom:** CLI exits with missing credential error.
- **Fix:** Set `GEMINI_API_KEY` in your shell, or pass `--load-dotenv` if using `.local/.env`.

## Concurrent Campaign Lock
- **Symptom:** `active.lock` prevents starting a second run on the same repository/commit.
- **Fix:** Wait for the active process to finish. Ownward never steals a lock held by a live PID.
