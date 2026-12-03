# Verification & Harbor

[← Back to README](../README.md)

Ownward packages every generated task as a **Harbor v0.25.x** task directory and validates it inside isolated Linux Docker containers.

## Harbor Package Structure

```text
<task-slug>/
├── instruction.md        # Formal task specification
├── task.toml             # Harbor metadata, timeouts, and environment config
├── environment/
│   └── Dockerfile        # Pinned baseline checkout + build environment
├── solution/
│   ├── solve.sh          # Applies solution.patch and builds
│   └── solution.patch    # Verified git diff against base commit
└── tests/
    ├── test.sh           # Runs regression suite + new feature tests, writes reward.txt
    ├── fail_to_pass.json # Target feature test identifiers
    └── pass_to_pass.json # Grounded regression test files
```

## Acceptance Criteria

Every accepted task must pass:
1. **`harbor lint`:** Clean metadata and package structure.
2. **`nop` (`0.0`):** On the unpatched baseline, all new feature tests fail cleanly (`reward = 0.0`).
3. **`oracle` (`1.0`):** After applying `solution.patch`, the build succeeds, all regression tests pass, and all new feature tests pass (`reward = 1.0`).

## CLI Verification Commands

```bash
node tools/cli/dist/index.js harbor doctor
node tools/cli/dist/index.js harbor lint <taskDir>
node tools/cli/dist/index.js harbor run <taskDir> --mode both
node tools/cli/dist/index.js harbor validate <taskDir>
```
