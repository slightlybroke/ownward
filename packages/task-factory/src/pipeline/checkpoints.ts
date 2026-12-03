import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as z from 'zod'
import {
  CandidateFeatureSchema,
  CriticalReviewSchema,
  FeatureRequirementsSchema,
  IndependentTestsSchema,
  ReferenceImplementationSchema,
  type CandidateFeature,
  type CriticalReviewResult,
  type FeatureRequirements,
  type IndependentTestsPlan,
  type ReferenceImplementationPlan,
} from './schemas'

export type CheckpointStageId =
  | 'repository_intelligence'
  | 'feature_discovery'
  | 'candidate_selection'
  | 'requirements_generation'
  | 'test_generation'
  | 'reference_implementation'
  | 'critical_review'
  | 'harbor_packaging'
  | 'validation'
  | 'repair'

const StageUsageSchema = z
  .object({
    promptTokens: z.number().int().nonnegative(),
    cachedInputTokens: z.number().int().nonnegative().optional(),
    completionTokens: z.number().int().nonnegative(),
    thinkingTokens: z.number().int().nonnegative().optional(),
    totalTokens: z.number().int().nonnegative(),
    estimatedCostUsd: z.number().nonnegative().optional(),
    pricingStatus: z.enum(['known', 'unknown']),
  })
  .optional()

function makeStageEnvelopeSchema<T extends z.ZodTypeAny>(dataSchema: T) {
  return z.object({
    runId: z.string().min(1),
    sourceRepo: z.string().min(1),
    baseCommit: z.string().min(1),
    stage: z.string().min(1),
    inputHash: z.string().min(16),
    outputHash: z.string().min(16),
    providerId: z.string().min(1),
    model: z.string().min(1),
    promptVersion: z.string().min(1),
    validationStatus: z.enum(['valid', 'invalid']),
    usage: StageUsageSchema,
    timestamp: z.string().min(1),
    data: dataSchema,
  })
}

const PackagingArtifactSchema = z.object({
  packagePath: z.string().min(1),
  solutionPatchHash: z.string().min(16),
  verifierArtifactHashes: z.record(z.string(), z.string()),
})

const ValidationArtifactSchema = z.object({
  validated: z.boolean(),
  repairAttempts: z.number().int().nonnegative(),
  nopPassed: z.boolean(),
  nopReward: z.number().nullable(),
  oraclePassed: z.boolean(),
  oracleReward: z.number().nullable(),
  rejectionReason: z.string().optional(),
})

const CandidateOutcomeClassificationSchema = z.enum([
  'accepted',
  'technically_invalid_candidate',
  'already_present_in_baseline',
  'provider_unavailable',
  'rate_limited',
  'output_truncated',
  'invalid_structured_response',
  'reference_implementation_failed',
  'verifier_failed',
  'deferred_defect',
  'budget_exhausted',
])

const CandidateCheckpointSchema = z.object({
  slug: z.string().min(1),
  outcomeStatus: CandidateOutcomeClassificationSchema.optional(),
  outcomeReason: z.string().optional(),
  requirements: makeStageEnvelopeSchema(FeatureRequirementsSchema).optional(),
  tests: makeStageEnvelopeSchema(IndependentTestsSchema).optional(),
  implementation: makeStageEnvelopeSchema(ReferenceImplementationSchema).optional(),
  criticalReview: makeStageEnvelopeSchema(CriticalReviewSchema).optional(),
  packaging: makeStageEnvelopeSchema(PackagingArtifactSchema).optional(),
  validation: makeStageEnvelopeSchema(ValidationArtifactSchema).optional(),
  verifiedSolutionPatch: z.string().optional(),
  verifierChangeReasons: z.array(z.string()).optional(),
  invalidationLog: z
    .array(
      z.object({
        timestamp: z.string(),
        stage: z.string(),
        reason: z.string(),
        actor: z.string(),
        previousOutputHash: z.string().optional(),
      }),
    )
    .optional(),
  repairHistory: z
    .array(
      z.object({
        attempt: z.number().int().positive(),
        category: z.string(),
        diagnosis: z.string(),
        timestamp: z.string(),
      }),
    )
    .default([]),
})

export const CheckpointStateSchema = z.object({
  schemaVersion: z.literal('1.0'),
  runId: z.string().min(1),
  sourceRepo: z.string().min(1),
  baseCommit: z.string().min(1),
  status: z.enum([
    'running',
    'paused_provider_unavailable',
    'paused_budget_exhausted',
    'completed',
  ]),
  pauseReason: z.string().optional(),
  featureDiscovery: makeStageEnvelopeSchema(z.array(CandidateFeatureSchema)).optional(),
  candidateSelection: makeStageEnvelopeSchema(z.array(CandidateFeatureSchema)).optional(),
  candidates: z.record(z.string(), CandidateCheckpointSchema).default({}),
  updatedAt: z.string().min(1),
})

export type StageEnvelope<T> = {
  readonly runId: string
  readonly sourceRepo: string
  readonly baseCommit: string
  readonly stage: string
  readonly inputHash: string
  readonly outputHash: string
  readonly providerId: string
  readonly model: string
  readonly promptVersion: string
  readonly validationStatus: 'valid' | 'invalid'
  readonly usage?: z.infer<typeof StageUsageSchema>
  readonly timestamp: string
  readonly data: T
}

export type PackagingCheckpointData = z.infer<typeof PackagingArtifactSchema>
export type ValidationCheckpointData = z.infer<typeof ValidationArtifactSchema>
export type CandidateCheckpoint = z.infer<typeof CandidateCheckpointSchema>
export type CheckpointState = z.infer<typeof CheckpointStateSchema>

export function canonicalHash(value: unknown): string {
  const normalized = normalizeForHash(value)
  return createHash('sha256').update(JSON.stringify(normalized), 'utf8').digest('hex')
}

function normalizeForHash(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => normalizeForHash(item))
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const val = (value as Record<string, unknown>)[key]
      if (val !== undefined) {
        out[key] = normalizeForHash(val)
      }
    }
    return out
  }
  return value
}

export function createStageEnvelope<T>(params: {
  readonly runId: string
  readonly sourceRepo: string
  readonly baseCommit: string
  readonly stage: CheckpointStageId
  readonly inputHash: string
  readonly providerId: string
  readonly model: string
  readonly promptVersion: string
  readonly usage?: z.infer<typeof StageUsageSchema>
  readonly data: T
}): StageEnvelope<T> {
  return {
    runId: params.runId,
    sourceRepo: params.sourceRepo,
    baseCommit: params.baseCommit,
    stage: params.stage,
    inputHash: params.inputHash,
    outputHash: canonicalHash(params.data),
    providerId: params.providerId,
    model: params.model,
    promptVersion: params.promptVersion,
    validationStatus: 'valid',
    ...(params.usage !== undefined ? { usage: params.usage } : {}),
    timestamp: new Date().toISOString(),
    data: params.data,
  }
}

export function isEnvelopeReusable<T>(
  envelope: StageEnvelope<T> | undefined,
  expectedInputHash: string,
): envelope is StageEnvelope<T> {
  if (!envelope) return false
  if (envelope.validationStatus !== 'valid') return false
  if (envelope.inputHash !== expectedInputHash) return false
  return canonicalHash(envelope.data) === envelope.outputHash
}

/**
 * Invalidates a candidate stage and all downstream stages derived from it
 * while preserving independent sibling stages (e.g. changing tests leaves
 * independent reference implementation intact unless requirements changed).
 */
export function invalidateCandidateDownstream(
  cand: CandidateCheckpoint,
  changedStage:
    | 'requirements_generation'
    | 'test_generation'
    | 'reference_implementation'
    | 'critical_review',
): CandidateCheckpoint {
  const next: CandidateCheckpoint = { ...cand }
  switch (changedStage) {
    case 'requirements_generation':
      delete next.requirements
      delete next.tests
      delete next.implementation
      delete next.criticalReview
      delete next.packaging
      delete next.validation
      return next
    case 'test_generation':
      delete next.tests
      delete next.criticalReview
      delete next.packaging
      delete next.validation
      return next
    case 'reference_implementation':
      delete next.implementation
      delete next.criticalReview
      delete next.packaging
      delete next.validation
      return next
    case 'critical_review':
      delete next.criticalReview
      delete next.packaging
      delete next.validation
      return next
  }
}

/**
 * Auditable stage invalidation that records why and by whom a stage was
 * invalidated while preserving `repairHistory` and prior audit entries.
 */
export function invalidateCandidateStageAudited(
  cand: CandidateCheckpoint,
  stage: 'requirements_generation' | 'test_generation' | 'reference_implementation' | 'critical_review',
  reason: string,
  actor = 'system',
): CandidateCheckpoint {
  const prevHash =
    stage === 'requirements_generation'
      ? cand.requirements?.outputHash
      : stage === 'test_generation'
        ? cand.tests?.outputHash
        : stage === 'reference_implementation'
          ? cand.implementation?.outputHash
          : cand.criticalReview?.outputHash

  const next = invalidateCandidateDownstream(cand, stage)
  delete next.outcomeStatus
  delete next.outcomeReason
  return {
    ...next,
    invalidationLog: [
      ...(cand.invalidationLog ?? []),
      {
        timestamp: new Date().toISOString(),
        stage,
        reason,
        actor,
        ...(prevHash !== undefined ? { previousOutputHash: prevHash } : {}),
      },
    ],
  }
}

export class TaskCheckpointStore {
  readonly stateFilePath: string

  constructor(
    private readonly outputDir: string,
    private readonly runId: string,
  ) {
    this.stateFilePath = join(outputDir, 'checkpoints', runId, 'checkpoint-state.json')
  }

  createInitialState(sourceRepo: string, baseCommit: string): CheckpointState {
    return {
      schemaVersion: '1.0',
      runId: this.runId,
      sourceRepo,
      baseCommit,
      status: 'running',
      candidates: {},
      updatedAt: new Date().toISOString(),
    }
  }

  async loadOrCreate(params: {
    readonly sourceRepo: string
    readonly baseCommit: string
    readonly resume: boolean
  }): Promise<{ readonly state: CheckpointState; readonly resumed: boolean }> {
    if (!params.resume || !existsSync(this.stateFilePath)) {
      return {
        state: this.createInitialState(params.sourceRepo, params.baseCommit),
        resumed: false,
      }
    }

    let rawJson: unknown
    try {
      rawJson = JSON.parse(await readFile(this.stateFilePath, 'utf8'))
    } catch {
      return {
        state: this.createInitialState(params.sourceRepo, params.baseCommit),
        resumed: false,
      }
    }

    const parsed = CheckpointStateSchema.safeParse(rawJson)
    if (!parsed.success) {
      return {
        state: this.createInitialState(params.sourceRepo, params.baseCommit),
        resumed: false,
      }
    }

    if (
      parsed.data.sourceRepo !== params.sourceRepo ||
      parsed.data.baseCommit.toLowerCase() !== params.baseCommit.toLowerCase()
    ) {
      return {
        state: this.createInitialState(params.sourceRepo, params.baseCommit),
        resumed: false,
      }
    }

    return {
      state: { ...parsed.data, status: 'running' },
      resumed: true,
    }
  }

  async save(state: CheckpointState): Promise<void> {
    const dir = join(this.outputDir, 'checkpoints', this.runId)
    await mkdir(dir, { recursive: true })
    const updated: CheckpointState = {
      ...state,
      updatedAt: new Date().toISOString(),
    }
    const tmpPath = `${this.stateFilePath}.tmp`
    await writeFile(tmpPath, JSON.stringify(updated, null, 2) + '\n', 'utf8')
    await rename(tmpPath, this.stateFilePath)
  }
}

export type {
  CandidateFeature,
  CriticalReviewResult,
  FeatureRequirements,
  IndependentTestsPlan,
  ReferenceImplementationPlan,
}
