/**
 * Harbor v0.25.x task type contracts.
 *
 * Verified against installed harbor==0.25.0 (`harbor.models.task.config.TaskConfig`
 * and `harbor.lint.task`).
 */

/** Supported Harbor task schema version for this integration. */
export const HARBOR_SCHEMA_VERSION = '1.4' as const

/** The two validation modes mandated by the hackathon specification. */
export type HarborRunMode = 'nop' | 'oracle'

/** Harbor 0.25.x NetworkMode enum values. */
export type HarborNetworkMode = 'public' | 'allowlist' | 'no-network'

/** Harbor 0.25.x VerifierEnvironmentMode enum values. */
export type HarborVerifierMode = 'shared' | 'separate'

export type HarborValidationStatus =
  | 'passed'
  | 'failed'
  | 'partial_credit'
  | 'build_failure'
  | 'test_execution_failure'
  | 'timeout'
  | 'missing_reward'
  | 'malformed_reward'
  | 'invalid_task_metadata'
  | 'missing_artifacts'
  | 'infrastructure_failure'

export interface HarborTaskToml {
  readonly schema_version: typeof HARBOR_SCHEMA_VERSION
  readonly task: {
    /** Package name in org/name format (required by Harbor PackageInfo). */
    readonly name: string
    readonly authors: ReadonlyArray<{
      readonly name: string
      readonly email?: string
    }>
  }
  readonly metadata: HarborTaskMetadata
  readonly environment: {
    readonly os?: 'linux' | 'windows'
    readonly network_mode: HarborNetworkMode
    readonly allowed_hosts?: readonly string[]
    readonly cpus: number
    readonly memory_mb: number
    readonly storage_mb?: number
    readonly build_timeout_sec?: number
  }
  readonly agent: {
    readonly timeout_sec: number
    readonly user?: string
  }
  readonly verifier: {
    readonly timeout_sec: number
    readonly environment_mode?: HarborVerifierMode
    readonly env?: Record<string, string>
  }
  readonly solution?: {
    readonly env?: Record<string, string>
  }
}

export interface HarborTaskMetadata {
  readonly description: string
  readonly difficulty_explanation: string
  readonly category: string
  readonly tags: readonly string[]
  /**
   * Full 40-character commit SHA of the repository baseline.
   * Stored in [metadata] so Harbor's unknown-config-field lint rule passes
   * while TaskConfig.metadata preserves base_commit.
   */
  readonly base_commit: string
  /** Source repository in "org/repo" format, e.g. "colinhacks/zod". */
  readonly source_repo: string
  /** Upstream repository license identifier, e.g. "MIT". */
  readonly license: string
}

/**
 * Ownward's internal representation of a Harbor task.
 * Repository-agnostic: repository-specific files are provided via maps.
 */
export interface HarborTaskSpec {
  /** Slug used as the task directory name. */
  readonly taskSlug: string
  /** Rendered content of instruction.md (the only file visible to the agent). */
  readonly instruction: string
  /**
   * Reference implementation provided as a unified diff patch.
   * Written to solution/solution.patch (or solution/reference.patch) and applied by solve.sh.
   */
  readonly solutionPatch: string
  /** Filename for the patch inside solution/ (defaults to 'solution.patch'). */
  readonly solutionPatchFilename?: string
  /** SWE-bench style: test identifiers expected to fail on baseline and pass after solution. */
  readonly failToPass: readonly string[]
  /** SWE-bench style: existing test identifiers expected to pass before and after solution. */
  readonly passToPass: readonly string[]
  /** Content of the verifier entrypoint script (tests/test.sh). */
  readonly testScript: string
  /** Content of the oracle solution entrypoint script (solution/solve.sh). */
  readonly solveScript: string
  /** Additional files placed inside tests/ (relative path -> content). */
  readonly extraTestFiles?: Readonly<Record<string, string>>
  /** Additional files placed inside solution/ (relative path -> content). */
  readonly extraSolutionFiles?: Readonly<Record<string, string>>
  /** Content of environment/Dockerfile. */
  readonly dockerfile: string
  /** task.toml metadata and configuration. */
  readonly toml: HarborTaskToml
}

export interface HarborLintFinding {
  readonly rule: string
  readonly path: string
  readonly message: string
  readonly line?: number | null
  readonly column?: number | null
}

export interface HarborValidationResult {
  readonly mode: HarborRunMode
  readonly taskSlug: string
  readonly status: HarborValidationStatus
  readonly reward: number | null
  readonly passed: boolean
  readonly exitCode: number | null
  readonly durationMs: number
  readonly failureCause?: string | null
  readonly exceptionType?: string | null
  readonly exceptionMessage?: string | null
  readonly verifierStdout?: string
  readonly trialResultPath?: string
  readonly outputDir: string
  readonly stdout: string
  readonly stderr: string
  readonly ranAt: string
}

export interface HarborEnvironmentDiagnostics {
  readonly harborBin: string
  readonly harborVersion: string | null
  readonly dockerAvailable: boolean
  readonly dockerOsType: string | null
  readonly dockerServerVersion: string | null
  readonly errors: readonly string[]
}

export interface HarborValidationReport {
  readonly taskSlug: string
  readonly repositoryUrl: string
  readonly baseCommit: string
  readonly harborVersion: string | null
  readonly executionEnvironment: {
    readonly os: string
    readonly dockerOsType: string | null
    readonly dockerServerVersion: string | null
  }
  readonly artifactHashes: Readonly<Record<string, string>>
  readonly patchHash: string
  readonly testIdentifiers: {
    readonly failToPass: readonly string[]
    readonly passToPass: readonly string[]
  }
  readonly lintFindings: readonly HarborLintFinding[]
  readonly nopResult: HarborValidationResult
  readonly oracleResult: HarborValidationResult
  readonly generatedAt: string
}
