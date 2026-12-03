# Coding Task Factory

[← Back to README](../README.md)

The Coding Task Factory (`packages/task-factory`) automates end-to-end benchmark and feature-task generation from a pinned repository commit.

## Pipeline Stages

```mermaid
flowchart LR
  A["1. Repo Intelligence\n(Pinned Commit)"] --> B["2. Feature Discovery\n& Diversity Selection"]
  B --> C["3. Novelty Gate\n(Reject Existing)"]
  C --> D["4. Requirements\nGeneration"]
  D --> E["5. Independent Test\nAuthoring (Worktree)"]
  E --> F["6. Docker Baseline\nGate (0/N Pass)"]
  F --> G["7. Reference Impl\n(Separate Worktree)"]
  G --> H["8. Harbor Package\n& Lint + nop + oracle"]
```

## Key Guarantees

- **Strict Role Separation:** `test_authoring` runs in an isolated git worktree with zero access to reference implementations. `reference_implementation` runs in a separate worktree with verifier paths blocked.
- **Docker Baseline Gate:** Before generating a reference implementation, the new feature tests are executed against the unpatched baseline inside Docker. If any test passes unexpectedly on baseline, the candidate is rejected or repaired.
- **Bounded Repair:** Failures are classified (`build_failure`, `oracle_test_failure`, `baseline_regression`, `lint`) and routed to the appropriate target (`solution` or `tests`) within `--max-repairs`.
- **Checkpointing:** Every stage is content-hashed (`inputHash` / `outputHash`) so interrupted runs can resume cleanly with `--resume`.
