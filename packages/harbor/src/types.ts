/**
 * Harbor v0.25.x task type contracts.
 *
 * All types are derived from the official hackathon specification and Harbor
 * v0.25.x documentation. Do not add fields that are not documented.
 *
 * Key specification requirements:
 * - schema_version: "1.4"
 * - base_commit: full 40-character SHA-1
 * - Validation: nop run expects reward 0.0; oracle run expects reward 1.0
 * - Reward path: /logs/verifier/reward.txt inside the container
 * - SWE-bench style: tests/fail_to_pass.json + tests/pass_to_pass.json
 */

/** Supported Harbor task schema version for this integration. */
export const HARBOR_SCHEMA_VERSION = '1.4' as const

/** The two validation modes mandated by the hackathon specification. */
export type HarborRunMode = 'nop' | 'oracle'

export interface HarborTaskToml {
  readonly schema_version: typeof HARBOR_SCHEMA_VERSION
  readonly task: {
    readonly name: string
    readonly authors: ReadonlyArray<{
      readonly name: string
      readonly email: string
    }>
  }
  readonly metadata: HarborTaskMetadata
  readonly environment: {
    readonly network_mode: 'public' | 'allowlist' | 'none'
    readonly cpus: number
    readonly memory_mb: number
    readonly storage_mb?: number
  }
  readonly agent: {
    readonly timeout_sec: number
  }
  readonly verifier: {
    readonly timeout_sec: number
  }
  readonly solution?: {
    readonly env?: Record<string, string>
  }
  /**
   * Full 40-character commit SHA of the repository baseline.
   * Required by the hackathon spec. Must be recorded in task.toml.
   */
  readonly base_commit: string
  /**
   * The source repository in "org/repo" format.
   * e.g. "colinhacks/zod"
   */
  readonly source_repo: string
}

export interface HarborTaskMetadata {
  readonly description: string
  readonly difficulty_explanation: string
  readonly category: string
  readonly tags: readonly string[]
}

/**
 * Ownward's internal representation of a Harbor task.
 * This is the source from which the task package directory is written.
 */
export interface HarborTaskSpec {
  /** Slug used as the task directory name, e.g. "zod-string-email-validation" */
  readonly taskSlug: string

  /** Rendered content of instruction.md */
  readonly instruction: string

  /**
   * The reference implementation provided as a unified diff patch.
   * Applied by the oracle agent via patch(1) or git apply.
   */
  readonly solutionPatch: string

  /**
   * SWE-bench style: identifiers of tests that should FAIL on baseline
   * and PASS after the solution is applied.
   */
  readonly failToPass: readonly string[]

  /**
   * SWE-bench style: identifiers of tests that should PASS both before
   * and after the solution (regression tests).
   */
  readonly passToPass: readonly string[]

  /**
   * Content of the test runner script (tests/test.sh).
   * Must write reward to /logs/verifier/reward.txt.
   */
  readonly testScript: string

  /**
   * Content of the oracle solution script (solution/solve.sh).
   * Applies the solution patch and prepares the environment.
   */
  readonly solveScript: string

  /**
   * Content of the environment Dockerfile.
   * Must start from the baseline commit of the source repository.
   */
  readonly dockerfile: string

  /** task.toml metadata and configuration. */
  readonly toml: HarborTaskToml
}

export interface HarborValidationResult {
  readonly mode: HarborRunMode
  readonly taskSlug: string
  readonly reward: number | null
  readonly passed: boolean
  readonly exitCode: number | null
  /** Raw stdout from harbor run */
  readonly stdout: string
  /** Raw stderr from harbor run */
  readonly stderr: string
  readonly ranAt: string
}
