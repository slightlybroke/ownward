import type {
  ExecutionBudgetLimits,
  ExecutionBudgetSnapshot,
  IntelligenceMode,
  WorkloadRole,
} from '@ownward/core'
import type { HarborValidationResult } from '@ownward/harbor'

/**
 * Task factory domain types.
 *
 * Repository-agnostic and provider-agnostic representations of discovered
 * feature candidates, requirements, test plans, provenance, and generated tasks.
 */

export type TaskFactoryStageName =
  | 'inspecting_project'
  | 'understanding_functionality'
  | 'resuming_checkpoint'
  | 'discovering_capability'
  | 'defining_behavior'
  | 'preparing_tests'
  | 'creating_implementation'
  | 'verifying_functionality'
  | 'checking_regressions'
  | 'resolving_failures'
  | 'paused'
  | 'completed_task'

export interface TaskFactoryProgressEvent {
  readonly runId: string
  readonly stage: TaskFactoryStageName
  readonly message: string
  readonly taskSlug?: string
  readonly timestamp: string
}

export type ExecutionBackend = 'direct' | 'agent'

export interface TaskFactoryInput {
  /** Absolute path to the local clone of the source repository. */
  readonly repositoryPath: string
  /** Full 40-character commit SHA to use as the baseline. */
  readonly baseCommit: string
  /** Source repository in "org/repo" format, e.g. "colinhacks/zod". */
  readonly sourceRepo: string
  /** Optional git clone URL for container Dockerfile generation. */
  readonly repositoryUrl?: string
  /** Optional stable run identifier; auto-generated if omitted. */
  readonly runId?: string
  /** When true, attempts to resume validated checkpoints for `runId`. */
  readonly resume?: boolean
  /** Execution backend for test authoring & reference implementation ('direct' or 'agent'). */
  readonly executionBackend?: ExecutionBackend
  /** Coding agent adapter ID when executionBackend === 'agent' (e.g. 'gemini-cli'). */
  readonly agentId?: string
  /** Explicit allowance extension for agent sessions when running with an agent backend. */
  readonly authorizeAgentSessions?: number
  /** Maximum session turns allowed per coding-agent invocation. */
  readonly agentMaxTurns?: number
  /** Timeout per coding-agent session in milliseconds. */
  readonly agentTimeoutMs?: number
  /** Number of distinct tasks to generate. */
  readonly taskCount: number
  /** Where to write the generated task packages and evidence report. */
  readonly outputDir: string
  /** Intelligence provider to use for generation. */
  readonly providerId: string
  /** Optional model identifier override; defaults to provider preference. */
  readonly model?: string
  /** Optional stage/workload-specific model overrides (e.g. Hydrogen for implementation/repair). */
  readonly roleModels?: Partial<Record<WorkloadRole, string>>
  /** Optional ordered fallback models tried once each only on transient overload/timeout. */
  readonly fallbackModels?: readonly string[]
  /** When true, enforces Free Tier eligibility before invoking fallback models. */
  readonly freeTierOnly?: boolean
  /** Intelligence mode controlling reasoning depth, context size, and repair count. */
  readonly mode?: IntelligenceMode
  /** Request, token, and dollar ceilings enforced across the campaign. */
  readonly budget?: ExecutionBudgetLimits
  /** Shared cross-process campaign lock & ledger directory. */
  readonly campaignDir?: string
  /** Optional explicit allowance extension requests (audited append-only). */
  readonly authorizeAdditionalRequests?: number
  /** Reason recorded when authorizing an additional campaign allowance. */
  readonly authorizationReason?: string
  /** Override max repair attempts (defaults to mode profile). */
  readonly maxRepairAttempts?: number
  /**
   * When true, skips Docker/Harbor execution after writing task packages
   * (useful for dry runs or offline unit testing without Docker).
   */
  readonly skipHarborValidation?: boolean
  /** Optional pinned Docker base image (including sha256 digest) for Node repos. */
  readonly baseDockerImage?: string
  /** Optional upstream license identifier for task.toml metadata. */
  readonly license?: string
  /** Optional candidate slugs to exclude (e.g. prior failed/deferred or manual benchmark fixtures). */
  readonly excludedCandidateSlugs?: readonly string[]
  readonly onProgress?: (event: TaskFactoryProgressEvent) => void
  readonly signal?: AbortSignal
}

export interface DiscoveredCandidateRecord {
  readonly slug: string
  readonly title: string
  readonly category: string
  readonly rationale: string
  readonly targetFiles: readonly string[]
  readonly selected: boolean
  readonly selectionNote: string
}

export interface TaskStageProvenance {
  readonly role: WorkloadRole
  readonly model: string
  readonly attempts: number
  readonly reusedFromCheckpoint?: boolean
  readonly totalTokens?: number
  readonly estimatedCostUsd?: number
}

export interface TaskProvenance {
  readonly runId: string
  readonly promptTemplateVersion: string
  readonly executionBackend?: ExecutionBackend
  readonly agentId?: string
  readonly providerId: string
  readonly model: string
  readonly mode: IntelligenceMode
  readonly sourceRepo: string
  readonly baseCommit: string
  readonly generatedAt: string
  readonly solutionPatchHash?: string
  readonly verifierArtifactHashes?: Readonly<Record<string, string>>
  readonly verifierChangeReasons?: readonly string[]
  readonly stages: readonly TaskStageProvenance[]
}

export interface TaskDiversityReport {
  readonly totalAccepted: number
  readonly uniqueCategories: readonly string[]
  readonly targetFileOverlapRatio: number
  readonly distinctModulesCovered: number
  readonly passed: boolean
  readonly notes: readonly string[]
}

export type CandidateOutcomeClassification =
  | 'accepted'
  | 'technically_invalid_candidate'
  | 'already_present_in_baseline'
  | 'provider_unavailable'
  | 'rate_limited'
  | 'output_truncated'
  | 'invalid_structured_response'
  | 'reference_implementation_failed'
  | 'verifier_failed'
  | 'deferred_defect'
  | 'budget_exhausted'

export interface GeneratedTask {
  /** Stable slug used as the task directory name. */
  readonly slug: string
  /** Short human-readable description. */
  readonly title: string
  /** Feature category discovered for diversity assessment. */
  readonly category?: string
  /** Complete feature specification presented to the evaluated agent. */
  readonly featureSpec: string
  /**
   * Which existing behaviors this task exercises.
   * Used to construct fail_to_pass and pass_to_pass lists.
   */
  readonly affectedBehaviors: readonly string[]
  /** Target source files touched by the reference solution. */
  readonly targetFiles?: readonly string[]
  /** Selected pass_to_pass regression test files. */
  readonly regressionTests?: readonly string[]
  /** Whether this task has passed both harbor nop and oracle checks. */
  readonly validated: boolean
  /** Final acceptance outcome after Harbor validation & repair gates. */
  readonly acceptanceStatus: 'accepted' | 'rejected' | 'deferred_recoverable'
  /** Detailed cause classification distinguishing recoverable failures from invalid candidates. */
  readonly outcomeClassification?: CandidateOutcomeClassification
  readonly rejectionReason?: string
  readonly repairAttempts: number
  readonly nopResult?: HarborValidationResult
  readonly oracleResult?: HarborValidationResult
  readonly provenance?: TaskProvenance
  /** Absolute path to the written task package directory, if written. */
  readonly packagePath?: string
}

export interface TaskFactoryOutput {
  readonly runId: string
  readonly resumed: boolean
  readonly status: 'completed' | 'paused_provider_unavailable' | 'paused_budget_exhausted'
  readonly pauseReason?: string
  readonly checkpointStatePath: string
  readonly reusedStages: readonly string[]
  readonly regeneratedStages: readonly string[]
  readonly promptTemplateVersion: string
  readonly sourceRepo: string
  readonly baseCommit: string
  readonly durationMs: number
  readonly contextSources: readonly string[]
  readonly discoveredCandidates: readonly DiscoveredCandidateRecord[]
  readonly tasks: readonly GeneratedTask[]
  readonly rejectedTasks: readonly GeneratedTask[]
  readonly deferredTasks?: readonly GeneratedTask[]
  readonly progressEvents: readonly TaskFactoryProgressEvent[]
  readonly generatedAt: string
  /** Summary of tasks that passed validation */
  readonly validatedCount: number
  readonly budget: ExecutionBudgetSnapshot
  readonly diversity: TaskDiversityReport
  readonly evidenceReportPath?: string
}
