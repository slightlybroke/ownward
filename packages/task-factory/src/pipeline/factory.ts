import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import {
  GeminiCliAdapter,
  type CodingAgentAdapter,
  type CodingAgentRegistry,
} from '@ownward/agents'
import {
  DEFAULT_BALANCED_MAX_REQUESTS,
  ExecutionBudgetTracker,
  NormalizedProviderError,
  getModeProfile,
  isTransientProviderFailureCode,
  type IntelligenceProvider,
  type IntelligenceProviderRegistry,
  type WorkloadRole,
} from '@ownward/core'
import {
  DurableCampaignLedger,
  acquireCampaignLock,
  deriveCampaignKey,
} from '@ownward/core/node'
import {
  HarborTaskPackageWriter,
  HarborValidator,
  type HarborValidationResult,
} from '@ownward/harbor'
import { inspectRepository } from '../repo/repositoryIntelligence'
import type {
  CandidateOutcomeClassification,
  DiscoveredCandidateRecord,
  GeneratedTask,
  TaskFactoryInput,
  TaskFactoryOutput,
  TaskFactoryProgressEvent,
  TaskFactoryStageName,
  TaskStageProvenance,
} from '../types/task'
import {
  TaskCheckpointStore,
  canonicalHash,
  createStageEnvelope,
  invalidateCandidateDownstream,
  isEnvelopeReusable,
  type CandidateCheckpoint,
  type CheckpointState,
  type StageEnvelope,
} from './checkpoints'
import { classifyHarborValidationFailure } from './classifier'
import { evaluateTaskDiversity, selectDiverseCandidates } from './diversity'
import {
  runBaselineBehavioralCheck,
  runVerifierPreflight,
  type BaselineBehaviorCheckResult,
} from './baselineVerifier'
import { verifyCandidateBaselineNovelty } from './novelty'
import {
  buildHarborTaskSpec,
  computeSha256,
  generateVerifiedPatchFromUpdates,
  resolveGroundedRegressionTests,
  verifyGeneratedTestsLocally,
} from './packaging'
import {
  TASK_FACTORY_PROMPT_VERSION,
  type CandidateFeature,
  type FeatureRequirements,
  type IndependentTestsPlan,
  type ReferenceImplementationPlan,
} from './schemas'
import {
  runBoundedRepairStage,
  runCandidateDiscoveryStage,
  runCriticalReviewStage,
  runIndependentTestStage,
  runReferenceImplementationStage,
  runRequirementsStage,
} from './stages'
import {
  runAgentDiscoveryRole,
  runAgentReferenceImplementationRole,
  runAgentRequirementsRole,
  runAgentTestAuthoringRole,
} from './agentStages'

export interface TaskFactoryDependencies {
  readonly provider?: IntelligenceProvider
  readonly providerRegistry?: IntelligenceProviderRegistry
  readonly agentAdapter?: CodingAgentAdapter
  readonly agentRegistry?: CodingAgentRegistry
  readonly harborValidator?: HarborValidator
  readonly writer?: HarborTaskPackageWriter
  readonly budgetTracker?: ExecutionBudgetTracker
  readonly baselineBehavioralChecker?: (params: {
    readonly snapshot: Awaited<ReturnType<typeof inspectRepository>>
    readonly tests: IndependentTestsPlan
  }) => Promise<BaselineBehaviorCheckResult>
}

function envelopeToProvenance<T>(
  role: TaskStageProvenance['role'],
  envelope: StageEnvelope<T>,
  reused: boolean,
  attempts = 1,
): TaskStageProvenance {
  return {
    role,
    model: envelope.model,
    attempts,
    reusedFromCheckpoint: reused,
    ...(envelope.usage?.totalTokens !== undefined
      ? { totalTokens: envelope.usage.totalTokens }
      : {}),
    ...(envelope.usage?.estimatedCostUsd !== undefined
      ? { estimatedCostUsd: envelope.usage.estimatedCostUsd }
      : {}),
  }
}

function classifyPauseError(
  err: unknown,
): {
  readonly status: 'paused_provider_unavailable' | 'paused_budget_exhausted'
  readonly reason: string
} | null {
  if (err instanceof NormalizedProviderError) {
    if (err.code === 'budget_exceeded') {
      return { status: 'paused_budget_exhausted', reason: err.message }
    }
    if (isTransientProviderFailureCode(err.code)) {
      return { status: 'paused_provider_unavailable', reason: err.message }
    }
    return null
  }
  const msg = err instanceof Error ? err.message : String(err)
  if (/budget_exceeded|execution budget exhausted|cost ceiling reached/i.test(msg)) {
    return { status: 'paused_budget_exhausted', reason: msg }
  }
  if (/provider_overloaded|http 503|service unavailable|rate_limited|http 429/i.test(msg)) {
    return { status: 'paused_provider_unavailable', reason: msg }
  }
  return null
}

function classifyCandidateFailure(err: unknown): {
  readonly classification: CandidateOutcomeClassification
  readonly recoverable: boolean
} {
  if (err instanceof NormalizedProviderError) {
    if (err.code === 'output_truncated') {
      return { classification: 'output_truncated', recoverable: true }
    }
    if (err.code === 'invalid_structured_output') {
      return { classification: 'invalid_structured_response', recoverable: true }
    }
    if (err.code === 'rate_limited' || err.code === 'quota_exhausted') {
      return { classification: 'rate_limited', recoverable: true }
    }
    if (isTransientProviderFailureCode(err.code)) {
      return { classification: 'provider_unavailable', recoverable: true }
    }
    if (err.code === 'budget_exceeded') {
      return { classification: 'budget_exhausted', recoverable: true }
    }
  }
  const msg = err instanceof Error ? err.message : String(err)
  if (/truncated at maxOutputTokens/i.test(msg)) {
    return { classification: 'output_truncated', recoverable: true }
  }
  if (/patch|hunk|test or verifier path/i.test(msg)) {
    return { classification: 'reference_implementation_failed', recoverable: false }
  }
  return { classification: 'technically_invalid_candidate', recoverable: false }
}

function checkFallbackModelSuitability(
  provider: IntelligenceProvider,
  modelId: string,
  freeTierOnly: boolean,
): { readonly suitable: boolean; readonly reason?: string } {
  const caps = provider.getModelCapabilities?.(modelId)
  if (!caps) {
    return { suitable: true }
  }
  if (!caps.compatibility.compatible || !caps.supportsText) {
    return { suitable: false, reason: caps.compatibility.reasons.join('; ') || 'incompatible model' }
  }
  if (caps.supportsStructuredOutput !== true) {
    return { suitable: false, reason: 'does not support guaranteed structured output' }
  }
  if (caps.availableOnAccount === false) {
    return { suitable: false, reason: 'not available on connected account' }
  }
  if (freeTierOnly && caps.pricing?.freeTierAvailable !== true) {
    return { suitable: false, reason: 'not Free Tier eligible' }
  }
  return { suitable: true }
}

async function runWithBoundedModelFallback<T>(params: {
  readonly provider: IntelligenceProvider
  readonly primaryModel: string
  readonly fallbackModels: readonly string[]
  readonly freeTierOnly: boolean
  readonly onFallbackSwitch: (fromModel: string, toModel: string, reason: string) => void
  readonly invoke: (model: string, maxAttempts?: number) => Promise<T>
}): Promise<T> {
  const hasFallbacks = params.fallbackModels.length > 0
  try {
    return await params.invoke(params.primaryModel, hasFallbacks ? 1 : undefined)
  } catch (primaryErr) {
    const isTransient =
      primaryErr instanceof NormalizedProviderError &&
      isTransientProviderFailureCode(primaryErr.code)
    if (!isTransient || !hasFallbacks) {
      throw primaryErr
    }
    const errMsg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr)
    let lastErr: unknown = primaryErr
    for (const fb of params.fallbackModels) {
      if (fb === params.primaryModel) continue
      const suit = checkFallbackModelSuitability(params.provider, fb, params.freeTierOnly)
      if (!suit.suitable) continue
      params.onFallbackSwitch(params.primaryModel, fb, errMsg)
      try {
        return await params.invoke(fb, 1)
      } catch (fbErr) {
        lastErr = fbErr
        if (
          !(fbErr instanceof NormalizedProviderError && isTransientProviderFailureCode(fbErr.code))
        ) {
          throw fbErr
        }
      }
    }
    throw lastErr
  }
}

/**
 * TaskFactory
 *
 * Orchestrates Ownward's end-to-end automated Coding Task Factory pipeline:
 * 1. Inspects repository baseline at pinned commit SHA.
 * 2. Discovers and selects diverse feature candidates absent from baseline.
 * 3. Generates requirements, independent feature tests, and verified patches.
 * 4. Packages Harbor v0.25.x tasks, freezes verifier hashes, and runs lint + nop + oracle checks.
 * 5. Performs failure classification and bounded repair within budget.
 * 6. Evaluates acceptance/diversity and writes factory provenance/evidence JSON.
 */
export class TaskFactory {
  constructor(private readonly deps: TaskFactoryDependencies = {}) { }

  async run(input: TaskFactoryInput): Promise<TaskFactoryOutput> {
    if (input.taskCount < 1) {
      throw new Error(`taskCount must be >= 1 (received ${input.taskCount})`)
    }

    const startedAt = Date.now()
    const runId = input.runId ?? `run-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(2).toString('hex')}`
    const mode = input.mode ?? 'balanced'
    const modeProfile = getModeProfile(mode)
    const maxRepairAttempts = input.maxRepairAttempts ?? modeProfile.defaultMaxRepairAttempts
    const outputDir = resolve(input.outputDir)
    await mkdir(outputDir, { recursive: true })

    const campaignKey = deriveCampaignKey({
      sourceRepo: input.sourceRepo,
      baseCommit: input.baseCommit,
    })
    const campaignDir =
      input.campaignDir !== undefined
        ? resolve(input.campaignDir)
        : join(dirname(outputDir), '.ownward-campaigns', campaignKey)

    const campaignLock = await acquireCampaignLock({
      campaignDir,
      campaignKey,
      runId,
    })

    try {
      const progressEvents: TaskFactoryProgressEvent[] = []
      const emitProgress = (
        stage: TaskFactoryStageName,
        message: string,
        taskSlug?: string,
      ): void => {
        const evt: TaskFactoryProgressEvent = {
          runId,
          stage,
          message,
          timestamp: new Date().toISOString(),
          ...(taskSlug !== undefined ? { taskSlug } : {}),
        }
        progressEvents.push(evt)
        input.onProgress?.(evt)
      }

      const defaultMaxRequests = Math.max(
        DEFAULT_BALANCED_MAX_REQUESTS * input.taskCount,
        modeProfile.defaultMaxRequestsPerTask * input.taskCount,
      )
      const requestedMaxRequests = input.budget?.maxRequests ?? defaultMaxRequests
      const priorHist = input.budget?.priorAccounting
      const durableLedger =
        input.budget?.durableCampaign?.ledger ??
        new DurableCampaignLedger(campaignDir, {
          campaignKey,
          sourceRepo: input.sourceRepo,
          baseCommit: input.baseCommit,
        })

      let ledgerState = await durableLedger.initializeOrLoad({
        initialAuthorizedCumulativeMaxRequests:
          (priorHist?.historicalRequestsUsed ?? 0) + requestedMaxRequests,
        ...(input.budget?.maxEstimatedCostUsd !== undefined
          ? {
            initialAuthorizedCumulativeMaxCostUsd:
              (priorHist?.historicalEstimatedCostUsd ?? 0) + input.budget.maxEstimatedCostUsd,
          }
          : {}),
        historicalBaselineRequestsUsed: priorHist?.historicalRequestsUsed ?? 0,
        historicalBaselineEstimatedCostUsd: priorHist?.historicalEstimatedCostUsd ?? 0,
        historicalUncertainOutcomesCount: priorHist?.historicalUncertainOutcomesCount ?? 0,
      })

      if (input.authorizeAdditionalRequests !== undefined && input.authorizeAdditionalRequests > 0) {
        const costIncrement =
          input.budget?.maxEstimatedCostUsd !== undefined && ledgerState.authorizedCumulativeMaxCostUsd !== undefined
            ? Math.max(0, Number((input.budget.maxEstimatedCostUsd - ledgerState.authorizedCumulativeMaxCostUsd).toFixed(6)))
            : input.budget?.maxEstimatedCostUsd

        ledgerState = await durableLedger.authorizeExtension({
          additionalRequests: input.authorizeAdditionalRequests,
          ...(costIncrement !== undefined && costIncrement > 0
            ? { additionalCostUsd: costIncrement }
            : {}),
          reason: input.authorizationReason ?? 'Explicit allowance extension',
          runId,
        })
      }

      if (input.authorizeAgentSessions !== undefined && input.authorizeAgentSessions > 0) {
        ledgerState = await durableLedger.authorizeAgentExtension({
          additionalSessions: input.authorizeAgentSessions,
          ...(input.agentMaxTurns !== undefined ? { maxTurnsPerSession: input.agentMaxTurns } : {}),
          reason: input.authorizationReason ?? 'Explicit agent session extension',
          runId,
        })
      }

      const executionBackend = input.executionBackend ?? 'direct'
      const codingAgent =
        executionBackend === 'agent'
          ? this.resolveAgent(input.agentId ?? 'gemini-cli')
          : undefined

      const priorReq = priorHist?.historicalRequestsUsed ?? 0
      const effectiveMaxRequests = Math.max(
        1,
        Math.min(
          ledgerState.requestsUsed - priorReq + requestedMaxRequests,
          ledgerState.authorizedCumulativeMaxRequests - priorReq,
        ),
      )

      const budgetTracker =
        this.deps.budgetTracker ??
        new ExecutionBudgetTracker({
          ...(input.budget ?? {}),
          maxRequests: effectiveMaxRequests,
          durableCampaign: {
            ledger: durableLedger,
            runId,
          },
        })
      budgetTracker.syncFromLedger(ledgerState)

      const provider = this.resolveProvider(input.providerId)
      if (!provider.isConfigured()) {
        throw new Error(
          `Provider "${provider.id}" is not configured with credentials. Connect an API key before running TaskFactory.`,
        )
      }

      const activeModel = input.model ?? provider.recommendedModel(mode)
      const resolveStageModel = (role: WorkloadRole): string => {
        const override = input.roleModels?.[role]
        if (!override) return activeModel
        const suit = checkFallbackModelSuitability(provider, override, input.freeTierOnly === true)
        if (!suit.suitable) {
          throw new Error(
            `Configured model "${override}" for role "${role}" is not eligible: ${suit.reason ?? 'incompatible'}`,
          )
        }
        return override
      }
      const writer = this.deps.writer ?? new HarborTaskPackageWriter(outputDir)
      const validator =
        this.deps.harborValidator ?? new HarborValidator(join(outputDir, '.harbor-runs'))

      const checkpointStore = new TaskCheckpointStore(outputDir, runId)
      const loadedCheckpoint = await checkpointStore.loadOrCreate({
        sourceRepo: input.sourceRepo,
        baseCommit: input.baseCommit,
        resume: input.resume === true,
      })
      let checkpointState: CheckpointState = loadedCheckpoint.state
      const resumed = loadedCheckpoint.resumed
      const reusedStages: string[] = []
      const regeneratedStages: string[] = []
      let runStatus: TaskFactoryOutput['status'] = 'completed'
      let pauseReason: string | undefined

      if (resumed) {
        emitProgress(
          'resuming_checkpoint',
          `Resuming run "${runId}" from validated checkpoint state.`,
        )
      }

      emitProgress('inspecting_project', `Inspecting repository baseline at ${input.baseCommit}.`)
      const snapshot = await inspectRepository({
        repositoryPath: input.repositoryPath,
        expectedCommit: input.baseCommit,
      })

      emitProgress(
        'understanding_functionality',
        `Indexed ${snapshot.sourceFiles.length} source files and ${snapshot.testFiles.length} test files across ${snapshot.packages.length} packages.`,
      )

      const evidenceReportPath = join(outputDir, 'factory-evidence.json')

      const discoveryInputHash = canonicalHash({
        sourceRepo: input.sourceRepo,
        baseCommit: snapshot.actualCommit,
        desiredCount: input.taskCount,
        mode,
        promptVersion: TASK_FACTORY_PROMPT_VERSION,
        sourceFilesSample: snapshot.sourceFiles.slice(0, 60).map((f) => f.path),
      })

      let discoveryEnvelope: StageEnvelope<CandidateFeature[]>
      let discoveryAttempts = 1
      let discoveryReused = false

      if (isEnvelopeReusable(checkpointState.featureDiscovery, discoveryInputHash)) {
        discoveryEnvelope = checkpointState.featureDiscovery
        discoveryReused = true
        reusedStages.push('feature_discovery')
      } else {
        emitProgress(
          'discovering_capability',
          'Discovering candidate feature opportunities absent from baseline.',
        )
        try {
          if (executionBackend === 'agent' && codingAgent?.id === 'agy') {
            const agentDiscRes = await runAgentDiscoveryRole({
              agent: codingAgent,
              ledger: durableLedger,
              runId,
              snapshot,
              desiredCount: input.taskCount,
              ...(input.excludedCandidateSlugs !== undefined
                ? { excludedCandidateSlugs: input.excludedCandidateSlugs }
                : {}),
              ...(input.model !== undefined ? { model: input.model } : {}),
              ...(input.agentTimeoutMs !== undefined ? { timeoutMs: input.agentTimeoutMs } : {}),
              ...(input.signal !== undefined ? { signal: input.signal } : {}),
            })
            discoveryAttempts = 1
            discoveryEnvelope = createStageEnvelope({
              runId,
              sourceRepo: input.sourceRepo,
              baseCommit: snapshot.actualCommit,
              stage: 'feature_discovery',
              inputHash: discoveryInputHash,
              providerId: codingAgent.id,
              model: agentDiscRes.agentResult.reportedModels[0] ?? activeModel,
              promptVersion: TASK_FACTORY_PROMPT_VERSION,
              data: [...agentDiscRes.data],
            })
          } else {
            const discoveryRes = await runCandidateDiscoveryStage({
              provider,
              model: resolveStageModel('repository_discovery'),
              mode,
              snapshot,
              desiredCount: input.taskCount,
              ...(input.excludedCandidateSlugs !== undefined
                ? { excludedCandidateSlugs: input.excludedCandidateSlugs }
                : {}),
              ...(input.signal !== undefined ? { signal: input.signal } : {}),
            })
            discoveryAttempts = discoveryRes.response.attempts
            discoveryEnvelope = createStageEnvelope({
              runId,
              sourceRepo: input.sourceRepo,
              baseCommit: snapshot.actualCommit,
              stage: 'feature_discovery',
              inputHash: discoveryInputHash,
              providerId: provider.id,
              model: discoveryRes.response.model,
              promptVersion: TASK_FACTORY_PROMPT_VERSION,
              ...(discoveryRes.response.usage !== undefined
                ? { usage: discoveryRes.response.usage }
                : {}),
              data: [...discoveryRes.data],
            })
          }
          checkpointState = {
            ...checkpointState,
            featureDiscovery: discoveryEnvelope,
          }
          delete checkpointState.candidateSelection
          regeneratedStages.push('feature_discovery')
          await checkpointStore.save(checkpointState)
        } catch (err) {
          const pause = classifyPauseError(err)
          if (!pause) throw err
          runStatus = pause.status
          pauseReason = pause.reason
          checkpointState = {
            ...checkpointState,
            status: pause.status,
            pauseReason: pause.reason,
          }
          await checkpointStore.save(checkpointState)
          emitProgress('paused', pause.reason)
          const pausedOutput: TaskFactoryOutput = {
            runId,
            resumed,
            status: runStatus,
            pauseReason,
            checkpointStatePath: checkpointStore.stateFilePath,
            reusedStages,
            regeneratedStages,
            promptTemplateVersion: TASK_FACTORY_PROMPT_VERSION,
            sourceRepo: input.sourceRepo,
            baseCommit: input.baseCommit,
            durationMs: Date.now() - startedAt,
            contextSources: Object.keys(snapshot.sampleExcerpts),
            discoveredCandidates: [],
            tasks: [],
            rejectedTasks: [],
            progressEvents,
            generatedAt: new Date().toISOString(),
            validatedCount: 0,
            budget: budgetTracker.snapshot(),
            diversity: evaluateTaskDiversity([]),
            evidenceReportPath,
          }
          await writeFile(evidenceReportPath, JSON.stringify(pausedOutput, null, 2) + '\n', 'utf8')
          return pausedOutput
        }
      }

      const selectionInputHash = canonicalHash({
        discoveryOutputHash: discoveryEnvelope.outputHash,
        taskCount: input.taskCount,
      })

      let candidateQueue: readonly CandidateFeature[]
      if (isEnvelopeReusable(checkpointState.candidateSelection, selectionInputHash)) {
        candidateQueue = checkpointState.candidateSelection.data
        reusedStages.push('candidate_selection')
      } else {
        const budgetNow = budgetTracker.snapshot()
        const deferredOrFailedSlugs = new Set([
          ...(input.excludedCandidateSlugs ?? []),
          ...Object.entries(checkpointState.candidates)
            .filter(([, cp]) =>
              cp.outcomeStatus === 'deferred_defect' ||
              cp.outcomeStatus === 'already_present_in_baseline' ||
              cp.outcomeStatus === 'verifier_failed' ||
              cp.outcomeStatus === 'reference_implementation_failed',
            )
            .map(([slug]) => slug),
        ])
        candidateQueue = selectDiverseCandidates(
          [...discoveryEnvelope.data],
          Math.min(discoveryEnvelope.data.length, input.taskCount + 3),
          new Set(),
          {
            remainingRequests: Math.max(0, budgetNow.maxRequests - budgetNow.requestsUsed),
            sourceFiles: new Set(snapshot.sourceFiles.map((f) => f.path)),
            deferredOrFailedSlugs,
            ...(snapshot.inventory !== undefined ? { inventory: snapshot.inventory } : {}),
          },
        )
        const selectionEnvelope = createStageEnvelope({
          runId,
          sourceRepo: input.sourceRepo,
          baseCommit: snapshot.actualCommit,
          stage: 'candidate_selection',
          inputHash: selectionInputHash,
          providerId: 'ownward',
          model: activeModel,
          promptVersion: TASK_FACTORY_PROMPT_VERSION,
          data: [...candidateQueue],
        })
        checkpointState = {
          ...checkpointState,
          candidateSelection: selectionEnvelope,
        }
        regeneratedStages.push('candidate_selection')
        await checkpointStore.save(checkpointState)
      }

      const selectedSlugs = new Set(candidateQueue.map((c) => c.slug))
      const discoveredCandidates: DiscoveredCandidateRecord[] = discoveryEnvelope.data.map((c) => ({
        slug: c.slug,
        title: c.title,
        category: c.category,
        rationale: c.rationale,
        targetFiles: c.targetFiles,
        selected: selectedSlugs.has(c.slug),
        selectionNote: selectedSlugs.has(c.slug)
          ? 'Queued by diversity selector.'
          : 'Skipped due to candidate cap or lower diversity rank.',
      }))

      const acceptedTasks: GeneratedTask[] = []
      const rejectedTasks: GeneratedTask[] = []
      const deferredTasks: GeneratedTask[] = []

      const repositoryUrl = input.repositoryUrl ?? `https://github.com/${input.sourceRepo}`
      const license = snapshot.license ?? input.license ?? 'MIT'

      // Deterministic baseline novelty pre-check on any resumed candidates that already have requirements
      for (const candidate of candidateQueue) {
        const existingCp = checkpointState.candidates[candidate.slug]
        if (!existingCp?.requirements || existingCp.outcomeStatus === 'already_present_in_baseline') {
          continue
        }
        const novelty = await verifyCandidateBaselineNovelty({
          snapshot,
          candidate,
          requirements: existingCp.requirements.data,
        })
        if (!novelty.novel) {
          const updatedCand: CandidateCheckpoint = {
            ...existingCp,
            outcomeStatus: 'already_present_in_baseline',
            outcomeReason: novelty.reason,
          }
          checkpointState = {
            ...checkpointState,
            candidates: {
              ...checkpointState.candidates,
              [candidate.slug]: updatedCand,
            },
          }
          await checkpointStore.save(checkpointState)
          emitProgress(
            'checking_regressions',
            `Rejected "${candidate.slug}" offline: ${novelty.reason}`,
            candidate.slug,
          )
        }
      }

      for (const candidate of candidateQueue) {
        if (acceptedTasks.length >= input.taskCount) break
        if (input.signal?.aborted) break
        if (input.excludedCandidateSlugs?.includes(candidate.slug)) continue

        const stages: TaskStageProvenance[] = [
          envelopeToProvenance('repository_discovery', discoveryEnvelope, discoveryReused, discoveryAttempts),
        ]
        let candCp: CandidateCheckpoint = checkpointState.candidates[candidate.slug] ?? {
          slug: candidate.slug,
          repairHistory: [],
        }

        if (candCp.outcomeStatus === 'already_present_in_baseline') {
          rejectedTasks.push({
            slug: candidate.slug,
            title: candCp.requirements?.data.title ?? candidate.title,
            category: candidate.category,
            featureSpec: candCp.requirements?.data.instructionMarkdown ?? candidate.rationale,
            affectedBehaviors: [],
            targetFiles: candidate.targetFiles,
            validated: false,
            acceptanceStatus: 'rejected',
            outcomeClassification: 'already_present_in_baseline',
            rejectionReason:
              candCp.outcomeReason ?? 'Proposed capability already exists in baseline source.',
            repairAttempts: 0,
          })
          continue
        }
        if (candCp.outcomeStatus === 'deferred_defect') {
          deferredTasks.push({
            slug: candidate.slug,
            title: candCp.requirements?.data.title ?? candidate.title,
            category: candidate.category,
            featureSpec: candCp.requirements?.data.instructionMarkdown ?? candidate.rationale,
            affectedBehaviors: [],
            targetFiles: candidate.targetFiles,
            validated: false,
            acceptanceStatus: 'deferred_recoverable',
            outcomeClassification: 'deferred_defect',
            rejectionReason:
              candCp.outcomeReason ?? 'Deferred due to specification, test, or patch-anchor defects.',
            repairAttempts: candCp.validation?.data.repairAttempts ?? candCp.repairHistory.length,
          })
          continue
        }
        const saveCandidateCheckpoint = async (updated: CandidateCheckpoint): Promise<void> => {
          candCp = updated
          checkpointState = {
            ...checkpointState,
            candidates: {
              ...checkpointState.candidates,
              [candidate.slug]: updated,
            },
          }
          await checkpointStore.save(checkpointState)
        }

        let repairAttempts = candCp.validation?.data.repairAttempts ?? candCp.repairHistory.length

        try {
          // Stage 3: Candidate eligibility verification (offline before requirements_generation)
          const preReqNovelty = await verifyCandidateBaselineNovelty({
            snapshot,
            candidate,
          })
          if (!preReqNovelty.novel) {
            await saveCandidateCheckpoint({
              ...candCp,
              outcomeStatus: 'already_present_in_baseline',
              outcomeReason: preReqNovelty.reason,
            })
            emitProgress(
              'checking_regressions',
              `Rejected "${candidate.slug}" before requirements generation: ${preReqNovelty.reason}`,
              candidate.slug,
            )
            rejectedTasks.push({
              slug: candidate.slug,
              title: candidate.title,
              category: candidate.category,
              featureSpec: candidate.rationale,
              affectedBehaviors: [],
              targetFiles: candidate.targetFiles,
              validated: false,
              acceptanceStatus: 'rejected',
              outcomeClassification: 'already_present_in_baseline',
              rejectionReason: preReqNovelty.reason,
              repairAttempts: 0,
            })
            continue
          }

          const reqInputHash = canonicalHash({
            candidate,
            baseCommit: snapshot.actualCommit,
            mode,
            promptVersion: TASK_FACTORY_PROMPT_VERSION,
          })

          let reqEnvelope: StageEnvelope<FeatureRequirements>
          if (isEnvelopeReusable(candCp.requirements, reqInputHash)) {
            reqEnvelope = candCp.requirements
            stages.push(envelopeToProvenance('requirements_generation', reqEnvelope, true))
            reusedStages.push(`${candidate.slug}:requirements_generation`)
          } else {
            if (candCp.requirements) {
              candCp = invalidateCandidateDownstream(candCp, 'requirements_generation')
            }
            emitProgress(
              'defining_behavior',
              `Defining formal requirements for "${candidate.title}".`,
              candidate.slug,
            )
            if (executionBackend === 'agent' && codingAgent?.id === 'agy') {
              const agentReqRes = await runAgentRequirementsRole({
                agent: codingAgent,
                ledger: durableLedger,
                runId,
                snapshot,
                candidate,
                ...(input.model !== undefined ? { model: input.model } : {}),
                ...(input.agentTimeoutMs !== undefined ? { timeoutMs: input.agentTimeoutMs } : {}),
                ...(input.signal !== undefined ? { signal: input.signal } : {}),
              })
              reqEnvelope = createStageEnvelope({
                runId,
                sourceRepo: input.sourceRepo,
                baseCommit: snapshot.actualCommit,
                stage: 'requirements_generation',
                inputHash: reqInputHash,
                providerId: codingAgent.id,
                model: agentReqRes.agentResult.reportedModels[0] ?? activeModel,
                promptVersion: TASK_FACTORY_PROMPT_VERSION,
                data: agentReqRes.data,
              })
              await saveCandidateCheckpoint({ ...candCp, requirements: reqEnvelope })
              stages.push(envelopeToProvenance('requirements_generation', reqEnvelope, false, 1))
              regeneratedStages.push(`${candidate.slug}:requirements_generation`)
            } else {
              const reqRes = await runRequirementsStage({
                provider,
                model: resolveStageModel('requirements_generation'),
                mode,
                snapshot,
                candidate,
                ...(input.signal !== undefined ? { signal: input.signal } : {}),
              })
              reqEnvelope = createStageEnvelope({
                runId,
                sourceRepo: input.sourceRepo,
                baseCommit: snapshot.actualCommit,
                stage: 'requirements_generation',
                inputHash: reqInputHash,
                providerId: provider.id,
                model: reqRes.response.model,
                promptVersion: TASK_FACTORY_PROMPT_VERSION,
                ...(reqRes.response.usage !== undefined ? { usage: reqRes.response.usage } : {}),
                data: reqRes.data,
              })
              await saveCandidateCheckpoint({ ...candCp, requirements: reqEnvelope })
              stages.push(
                envelopeToProvenance('requirements_generation', reqEnvelope, false, reqRes.response.attempts),
              )
              regeneratedStages.push(`${candidate.slug}:requirements_generation`)
            }
          }

          let requirements = reqEnvelope.data

          const novelty = await verifyCandidateBaselineNovelty({
            snapshot,
            candidate,
            requirements,
          })
          if (!novelty.novel) {
            await saveCandidateCheckpoint({
              ...candCp,
              outcomeStatus: 'already_present_in_baseline',
              outcomeReason: novelty.reason,
            })
            emitProgress(
              'checking_regressions',
              `Rejected "${candidate.slug}" offline: ${novelty.reason}`,
              candidate.slug,
            )
            rejectedTasks.push({
              slug: candidate.slug,
              title: requirements.title,
              category: candidate.category,
              featureSpec: requirements.instructionMarkdown,
              affectedBehaviors: [],
              targetFiles: candidate.targetFiles,
              validated: false,
              acceptanceStatus: 'rejected',
              outcomeClassification: 'already_present_in_baseline',
              rejectionReason: novelty.reason,
              repairAttempts: 0,
            })
            continue
          }

          const testsInputHash = canonicalHash({
            requirementsOutputHash: reqEnvelope.outputHash,
            existingRelatedTestFiles: candidate.existingRelatedTestFiles,
            testRunner: snapshot.testRunner,
            mode,
            promptVersion: TASK_FACTORY_PROMPT_VERSION,
          })

          let testsEnvelope: StageEnvelope<IndependentTestsPlan>
          if (isEnvelopeReusable(candCp.tests, testsInputHash)) {
            testsEnvelope = candCp.tests
            stages.push(envelopeToProvenance('test_generation', testsEnvelope, true))
            reusedStages.push(`${candidate.slug}:test_generation`)
          } else {
            if (candCp.tests) {
              candCp = invalidateCandidateDownstream(candCp, 'test_generation')
            }
            emitProgress(
              'preparing_tests',
              `Generating independent acceptance and regression test suite for "${candidate.slug}".`,
              candidate.slug,
            )
            if (executionBackend === 'agent' && codingAgent) {
              const agentTestOutcome = await runAgentTestAuthoringRole({
                agent: codingAgent,
                ledger: durableLedger,
                runId,
                snapshot,
                candidate,
                requirements,
                ...(input.model !== undefined ? { model: input.model } : {}),
                ...(input.agentMaxTurns !== undefined ? { maxTurns: input.agentMaxTurns } : {}),
                ...(input.agentTimeoutMs !== undefined ? { timeoutMs: input.agentTimeoutMs } : {}),
                ...(input.signal !== undefined ? { signal: input.signal } : {}),
              })
              testsEnvelope = createStageEnvelope({
                runId,
                sourceRepo: input.sourceRepo,
                baseCommit: snapshot.actualCommit,
                stage: 'test_generation',
                inputHash: testsInputHash,
                providerId: codingAgent.id,
                model: agentTestOutcome.agentResult.reportedModels[0] ?? activeModel,
                promptVersion: TASK_FACTORY_PROMPT_VERSION,
                data: agentTestOutcome.data,
              })
              await saveCandidateCheckpoint({ ...candCp, tests: testsEnvelope })
              stages.push(envelopeToProvenance('test_generation', testsEnvelope, false, 1))
              regeneratedStages.push(`${candidate.slug}:test_generation`)
            } else {
              const testRes = await runIndependentTestStage({
                provider,
                model: resolveStageModel('test_generation'),
                mode,
                snapshot,
                candidate,
                requirements,
                ...(input.signal !== undefined ? { signal: input.signal } : {}),
              })
              const normalizedTests: IndependentTestsPlan = {
                ...testRes.data,
                passToPassTestFiles: resolveGroundedRegressionTests(
                  testRes.data.passToPassTestFiles,
                  candidate.existingRelatedTestFiles,
                  snapshot,
                ),
              }
              testsEnvelope = createStageEnvelope({
                runId,
                sourceRepo: input.sourceRepo,
                baseCommit: snapshot.actualCommit,
                stage: 'test_generation',
                inputHash: testsInputHash,
                providerId: provider.id,
                model: testRes.response.model,
                promptVersion: TASK_FACTORY_PROMPT_VERSION,
                ...(testRes.response.usage !== undefined ? { usage: testRes.response.usage } : {}),
                data: normalizedTests,
              })
              await saveCandidateCheckpoint({ ...candCp, tests: testsEnvelope })
              stages.push(
                envelopeToProvenance('test_generation', testsEnvelope, false, testRes.response.attempts),
              )
              regeneratedStages.push(`${candidate.slug}:test_generation`)
            }
          }

          let testsPlan: IndependentTestsPlan = {
            ...testsEnvelope.data,
            passToPassTestFiles: resolveGroundedRegressionTests(
              testsEnvelope.data.passToPassTestFiles,
              candidate.existingRelatedTestFiles,
              snapshot,
              [candidate.slug, ...candidate.targetFiles],
            ),
          }

          const verifierArtifactHashes: Record<string, string> = {}
          for (const tf of testsPlan.testFiles) {
            verifierArtifactHashes[`tests/${tf.testFileName}`] = computeSha256(tf.content)
          }

          // Stage 6: Verifier preflight
          let localTestCheck = await runVerifierPreflight({
            tests: testsPlan,
            snapshot,
            candidate,
            requirements,
          })
          if (!localTestCheck.valid && !codingAgent && candCp.repairHistory.length < maxRepairAttempts) {
            candCp = {
              ...candCp,
              repairHistory: [
                ...candCp.repairHistory,
                {
                  attempt: candCp.repairHistory.length + 1,
                  category: 'verifier_defect',
                  diagnosis: localTestCheck.errors.join('; '),
                  timestamp: new Date().toISOString(),
                },
              ],
            }
            await saveCandidateCheckpoint(candCp)
            const repairedTestRes = await runIndependentTestStage({
              provider,
              model: resolveStageModel('test_generation'),
              mode,
              snapshot,
              candidate,
              requirements,
              repairContext: {
                previousTests: testsPlan,
                errors: localTestCheck.errors,
              },
              ...(input.signal !== undefined ? { signal: input.signal } : {}),
            })
            testsPlan = {
              ...repairedTestRes.data,
              passToPassTestFiles: resolveGroundedRegressionTests(
                repairedTestRes.data.passToPassTestFiles,
                candidate.existingRelatedTestFiles,
                snapshot,
                [candidate.slug, ...candidate.targetFiles],
              ),
            }
            for (const tf of testsPlan.testFiles) {
              verifierArtifactHashes[`tests/${tf.testFileName}`] = computeSha256(tf.content)
            }
            testsEnvelope = createStageEnvelope({
              runId,
              sourceRepo: input.sourceRepo,
              baseCommit: snapshot.actualCommit,
              stage: 'test_generation',
              inputHash: testsInputHash,
              providerId: provider.id,
              model: repairedTestRes.response.model,
              promptVersion: TASK_FACTORY_PROMPT_VERSION,
              ...(repairedTestRes.response.usage !== undefined
                ? { usage: repairedTestRes.response.usage }
                : {}),
              data: testsPlan,
            })
            await saveCandidateCheckpoint({ ...candCp, tests: testsEnvelope })
            stages.push(
              envelopeToProvenance(
                'test_generation',
                testsEnvelope,
                false,
                repairedTestRes.response.attempts,
              ),
            )
            regeneratedStages.push(`${candidate.slug}:test_generation_repair`)
            localTestCheck = await runVerifierPreflight({
              tests: testsPlan,
              snapshot,
              candidate,
              requirements,
            })
          }
          if (!localTestCheck.valid) {
            throw new Error(
              `Generated verifier failed pre-implementation deterministic check: ${localTestCheck.errors.join('; ')}`,
            )
          }

          // Stage 7: Mandatory actual baseline behavioral execution before reference_implementation
          const shouldSkipDockerBaselineInMockedTest =
            this.deps.harborValidator !== undefined && this.deps.baselineBehavioralChecker === undefined
          if (!candCp.implementation && !input.skipHarborValidation && !shouldSkipDockerBaselineInMockedTest) {
            let baselineBehavior = this.deps.baselineBehavioralChecker
              ? await this.deps.baselineBehavioralChecker({ snapshot, tests: testsPlan })
              : await runBaselineBehavioralCheck({ snapshot, tests: testsPlan })

            // Partial baseline pass (0 < passed < total) indicates a verifier defect (e.g. standalone control test),
            // whereas full pass (passed === total) indicates the feature already exists in baseline.
            if (
              !baselineBehavior.passed &&
              baselineBehavior.status === 'nop_unexpected_pass' &&
              baselineBehavior.passedTests > 0 &&
              baselineBehavior.passedTests < baselineBehavior.totalTests &&
              !codingAgent &&
              candCp.repairHistory.length < maxRepairAttempts
            ) {
              candCp = {
                ...candCp,
                repairHistory: [
                  ...candCp.repairHistory,
                  {
                    attempt: candCp.repairHistory.length + 1,
                    category: 'nop_unexpected_pass',
                    diagnosis: baselineBehavior.summary,
                    timestamp: new Date().toISOString(),
                  },
                ],
              }
              await saveCandidateCheckpoint(candCp)
              const repairedTestRes = await runIndependentTestStage({
                provider,
                model: resolveStageModel('test_generation'),
                mode,
                snapshot,
                candidate,
                requirements,
                repairContext: {
                  previousTests: testsPlan,
                  errors: [
                    baselineBehavior.summary,
                    'Consolidate positive/negative control assertions into test(...) blocks that also assert the missing behavior so every test block fails on the baseline.',
                  ],
                },
                ...(input.signal !== undefined ? { signal: input.signal } : {}),
              })
              testsPlan = {
                ...repairedTestRes.data,
                passToPassTestFiles: resolveGroundedRegressionTests(
                  repairedTestRes.data.passToPassTestFiles,
                  candidate.existingRelatedTestFiles,
                  snapshot,
                  [candidate.slug, ...candidate.targetFiles],
                ),
              }
              for (const tf of testsPlan.testFiles) {
                verifierArtifactHashes[`tests/${tf.testFileName}`] = computeSha256(tf.content)
              }
              testsEnvelope = createStageEnvelope({
                runId,
                sourceRepo: input.sourceRepo,
                baseCommit: snapshot.actualCommit,
                stage: 'test_generation',
                inputHash: testsInputHash,
                providerId: provider.id,
                model: repairedTestRes.response.model,
                promptVersion: TASK_FACTORY_PROMPT_VERSION,
                ...(repairedTestRes.response.usage !== undefined ? { usage: repairedTestRes.response.usage } : {}),
                data: testsPlan,
              })
              await saveCandidateCheckpoint({ ...candCp, tests: testsEnvelope })
              stages.push(
                envelopeToProvenance('test_generation', testsEnvelope, false, repairedTestRes.response.attempts),
              )
              regeneratedStages.push(`${candidate.slug}:test_generation_repair`)
              baselineBehavior = this.deps.baselineBehavioralChecker
                ? await this.deps.baselineBehavioralChecker({ snapshot, tests: testsPlan })
                : await runBaselineBehavioralCheck({ snapshot, tests: testsPlan })
            }

            if (!baselineBehavior.passed) {
              if (baselineBehavior.status === 'nop_unexpected_pass') {
                await saveCandidateCheckpoint({
                  ...candCp,
                  outcomeStatus: 'already_present_in_baseline',
                  outcomeReason: baselineBehavior.summary,
                })
                emitProgress(
                  'checking_regressions',
                  `Rejected "${candidate.slug}" at baseline behavioral gate: ${baselineBehavior.summary}`,
                  candidate.slug,
                )
                rejectedTasks.push({
                  slug: candidate.slug,
                  title: requirements.title,
                  category: candidate.category,
                  featureSpec: requirements.instructionMarkdown,
                  affectedBehaviors: testsPlan.failToPassIdentifiers,
                  targetFiles: candidate.targetFiles,
                  validated: false,
                  acceptanceStatus: 'rejected',
                  outcomeClassification: 'already_present_in_baseline',
                  rejectionReason: baselineBehavior.summary,
                  repairAttempts: 0,
                })
                continue
              }
              throw new Error(
                `Baseline behavioral gate failed (${baselineBehavior.status}): ${baselineBehavior.summary}`,
              )
            }
            emitProgress(
              'checking_regressions',
              `Baseline behavioral gate passed for "${candidate.slug}": ${baselineBehavior.summary}`,
              candidate.slug,
            )
          }

          const implInputHash = canonicalHash({
            requirementsOutputHash: reqEnvelope.outputHash,
            targetFiles: candidate.targetFiles,
            baseCommit: snapshot.actualCommit,
            mode,
            promptVersion: TASK_FACTORY_PROMPT_VERSION,
          })

          const fallbackModels = input.fallbackModels ?? []
          const freeTierOnly = input.freeTierOnly === true
          let activeImplModel = resolveStageModel('reference_implementation')

          let activeVerifiedPatch: string | undefined = candCp.verifiedSolutionPatch

          let implEnvelope: StageEnvelope<ReferenceImplementationPlan>
          if (isEnvelopeReusable(candCp.implementation, implInputHash)) {
            implEnvelope = candCp.implementation
            activeImplModel = implEnvelope.model
            stages.push(envelopeToProvenance('reference_implementation', implEnvelope, true))
            reusedStages.push(`${candidate.slug}:reference_implementation`)
          } else {
            if (candCp.implementation) {
              candCp = invalidateCandidateDownstream(candCp, 'reference_implementation')
            }
            emitProgress(
              'creating_implementation',
              `Generating reference implementation for "${candidate.slug}".`,
              candidate.slug,
            )
            if (executionBackend === 'agent' && codingAgent) {
              const implAgentOutcome = await runAgentReferenceImplementationRole({
                agent: codingAgent,
                ledger: durableLedger,
                runId,
                snapshot,
                candidate,
                requirements,
                blockedVerifierPaths: testsPlan.testFiles.map((t) => t.repoRelativeDestinationPath),
                ...(input.model !== undefined ? { model: input.model } : {}),
                ...(input.agentMaxTurns !== undefined ? { maxTurns: input.agentMaxTurns } : {}),
                ...(input.agentTimeoutMs !== undefined ? { timeoutMs: input.agentTimeoutMs } : {}),
                ...(input.signal !== undefined ? { signal: input.signal } : {}),
              })
              activeImplModel = implAgentOutcome.agentResult.reportedModels[0] ?? activeModel
              activeVerifiedPatch = implAgentOutcome.patch
              implEnvelope = createStageEnvelope({
                runId,
                sourceRepo: input.sourceRepo,
                baseCommit: snapshot.actualCommit,
                stage: 'reference_implementation',
                inputHash: implInputHash,
                providerId: codingAgent.id,
                model: activeImplModel,
                promptVersion: TASK_FACTORY_PROMPT_VERSION,
                data: implAgentOutcome.data,
              })
              await saveCandidateCheckpoint({
                ...candCp,
                implementation: implEnvelope,
                verifiedSolutionPatch: implAgentOutcome.patch,
              })
              stages.push(envelopeToProvenance('reference_implementation', implEnvelope, false, 1))
              regeneratedStages.push(`${candidate.slug}:reference_implementation`)
            } else {
              const implRes = await runWithBoundedModelFallback({
                provider,
                primaryModel: resolveStageModel('reference_implementation'),
                fallbackModels,
                freeTierOnly,
                onFallbackSwitch: (fromModel, toModel, reason) => {
                  emitProgress(
                    'resolving_failures',
                    `Primary model "${fromModel}" hit transient error; switching once to Free Tier eligible "${toModel}" (${reason.slice(0, 140)}).`,
                    candidate.slug,
                  )
                },
                invoke: (modelId, maxAttempts) =>
                  runReferenceImplementationStage({
                    provider,
                    model: modelId,
                    mode,
                    snapshot,
                    candidate,
                    requirements,
                    ...(maxAttempts !== undefined ? { maxAttempts } : {}),
                    ...(input.signal !== undefined ? { signal: input.signal } : {}),
                  }),
              })
              activeImplModel = implRes.response.model
              implEnvelope = createStageEnvelope({
                runId,
                sourceRepo: input.sourceRepo,
                baseCommit: snapshot.actualCommit,
                stage: 'reference_implementation',
                inputHash: implInputHash,
                providerId: provider.id,
                model: implRes.response.model,
                promptVersion: TASK_FACTORY_PROMPT_VERSION,
                ...(implRes.response.usage !== undefined ? { usage: implRes.response.usage } : {}),
                data: implRes.data,
              })
              await saveCandidateCheckpoint({ ...candCp, implementation: implEnvelope })
              stages.push(
                envelopeToProvenance('reference_implementation', implEnvelope, false, implRes.response.attempts),
              )
              regeneratedStages.push(`${candidate.slug}:reference_implementation`)
            }
          }

          let implPlan = implEnvelope.data

          let packagePath = ''
          let solutionPatchHash = ''
          let validated = false
          let nopResult: HarborValidationResult | undefined
          let oracleResult: HarborValidationResult | undefined
          let rejectionReason: string | undefined

          for (let attempt = 0; attempt <= maxRepairAttempts; attempt++) {
            const pkgInputHash = canonicalHash({
              sourceRepo: input.sourceRepo,
              baseCommit: snapshot.actualCommit,
              candidateSlug: candidate.slug,
              requirementsOutputHash: canonicalHash(requirements),
              testsOutputHash: canonicalHash(testsPlan),
              implementationOutputHash: canonicalHash(implPlan),
              baseDockerImage: input.baseDockerImage ?? null,
            })

            let pkgEnvelope = candCp.packaging
            if (
              isEnvelopeReusable(pkgEnvelope, pkgInputHash) &&
              existsSync(pkgEnvelope.data.packagePath)
            ) {
              packagePath = pkgEnvelope.data.packagePath
              solutionPatchHash = pkgEnvelope.data.solutionPatchHash
              if (attempt === 0) {
                reusedStages.push(`${candidate.slug}:harbor_packaging`)
              }
            } else {
              let solutionPatch: string
              try {
                solutionPatch =
                  activeVerifiedPatch ??
                  (await generateVerifiedPatchFromUpdates({
                    repositoryPath: input.repositoryPath,
                    baseCommit: input.baseCommit,
                    fileUpdates: implPlan.fileUpdates,
                  }))
              } catch (patchErr) {
                const patchMsg = patchErr instanceof Error ? patchErr.message : String(patchErr)
                if (attempt < maxRepairAttempts) {
                  repairAttempts += 1
                  emitProgress(
                    'resolving_failures',
                    `Patch application failed ("${patchMsg.slice(0, 120)}"); running bounded repair (${repairAttempts}/${maxRepairAttempts}).`,
                    candidate.slug,
                  )
                  const repairRes = await runWithBoundedModelFallback({
                    provider,
                    primaryModel: activeImplModel,
                    fallbackModels: [activeModel, ...fallbackModels],
                    freeTierOnly,
                    onFallbackSwitch: (fromModel, toModel) => {
                      emitProgress(
                        'resolving_failures',
                        `Switching repair model from "${fromModel}" to "${toModel}" after transient error.`,
                        candidate.slug,
                      )
                    },
                    invoke: (modelId, maxAttempts) =>
                      runBoundedRepairStage({
                        provider,
                        model: modelId,
                        mode,
                        snapshot,
                        requirements,
                        currentImplementation: implPlan,
                        currentTests: testsPlan,
                        failure: {
                          category: 'patch_apply_failed',
                          repairable: true,
                          recommendedTarget: 'solution',
                          summary: `Patch verification failed: ${patchMsg}`,
                          excerpt: patchMsg.slice(0, 1_500),
                        },
                        ...(maxAttempts !== undefined ? { maxAttempts } : {}),
                        ...(input.signal !== undefined ? { signal: input.signal } : {}),
                      }),
                  })
                  activeImplModel = repairRes.response.model
                  stages.push({
                    role: 'repair',
                    model: repairRes.response.model,
                    attempts: repairRes.response.attempts,
                    reusedFromCheckpoint: false,
                    ...(repairRes.response.usage?.totalTokens !== undefined
                      ? { totalTokens: repairRes.response.usage.totalTokens }
                      : {}),
                    ...(repairRes.response.usage?.estimatedCostUsd !== undefined
                      ? { estimatedCostUsd: repairRes.response.usage.estimatedCostUsd }
                      : {}),
                  })
                  if (repairRes.data.fileUpdates.length > 0) {
                    implPlan = { ...implPlan, fileUpdates: repairRes.data.fileUpdates }
                  }
                  if (repairRes.data.testFiles.length > 0) {
                    testsPlan = { ...testsPlan, testFiles: repairRes.data.testFiles }
                  }
                  await saveCandidateCheckpoint({
                    ...candCp,
                    repairHistory: [
                      ...candCp.repairHistory,
                      {
                        attempt: repairAttempts,
                        category: 'patch_apply_failed',
                        diagnosis: repairRes.data.diagnosis,
                        timestamp: new Date().toISOString(),
                      },
                    ],
                  })
                  continue
                }
                throw patchErr
              }
              solutionPatchHash = computeSha256(solutionPatch)

              const harborSpec = buildHarborTaskSpec({
                sourceRepo: input.sourceRepo,
                repositoryUrl,
                baseCommit: input.baseCommit,
                license,
                snapshot,
                candidate,
                requirements,
                tests: testsPlan,
                solutionPatch,
                ...(input.baseDockerImage !== undefined
                  ? { baseDockerImage: input.baseDockerImage }
                  : {}),
              })

              packagePath = await writer.write(harborSpec)
              pkgEnvelope = createStageEnvelope({
                runId,
                sourceRepo: input.sourceRepo,
                baseCommit: snapshot.actualCommit,
                stage: 'harbor_packaging',
                inputHash: pkgInputHash,
                providerId: 'harbor',
                model: 'harbor',
                promptVersion: TASK_FACTORY_PROMPT_VERSION,
                data: {
                  packagePath,
                  solutionPatchHash,
                  verifierArtifactHashes,
                },
              })
              const nextCand = { ...candCp, packaging: pkgEnvelope }
              delete nextCand.validation
              await saveCandidateCheckpoint(nextCand)
              if (attempt === 0) {
                regeneratedStages.push(`${candidate.slug}:harbor_packaging`)
              }
            }

            if (input.skipHarborValidation) {
              validated = true
              break
            }

            if (attempt === 0 && isEnvelopeReusable(candCp.validation, pkgEnvelope.outputHash)) {
              validated = candCp.validation.data.validated
              repairAttempts = candCp.validation.data.repairAttempts
              rejectionReason = candCp.validation.data.rejectionReason
              reusedStages.push(`${candidate.slug}:validation`)
              break
            }

            emitProgress(
              'verifying_functionality',
              `Running Harbor lint & nop checks for "${candidate.slug}".`,
              candidate.slug,
            )
            const lintFindings = await validator.lint(packagePath)
            if (lintFindings.length > 0) {
              const lintMsg = lintFindings.map((f) => `[${f.rule}] ${f.message}`).join('; ')
              const classified = classifyHarborValidationFailure({ lintError: lintMsg })
              rejectionReason = classified?.summary ?? lintMsg
              if (classified?.repairable && attempt < maxRepairAttempts) {
                repairAttempts += 1
                emitProgress(
                  'resolving_failures',
                  `Repairing lint issue (${repairAttempts}/${maxRepairAttempts}) for "${candidate.slug}".`,
                  candidate.slug,
                )
                const repairRes = await runWithBoundedModelFallback({
                  provider,
                  primaryModel: activeImplModel,
                  fallbackModels: [activeModel, ...fallbackModels],
                  freeTierOnly,
                  onFallbackSwitch: (fromModel, toModel) => {
                    emitProgress(
                      'resolving_failures',
                      `Switching repair model from "${fromModel}" to "${toModel}" after transient error.`,
                      candidate.slug,
                    )
                  },
                  invoke: (modelId, maxAttempts) =>
                    runBoundedRepairStage({
                      provider,
                      model: modelId,
                      mode,
                      snapshot,
                      requirements,
                      currentImplementation: implPlan,
                      currentTests: testsPlan,
                      failure: classified,
                      ...(maxAttempts !== undefined ? { maxAttempts } : {}),
                      ...(input.signal !== undefined ? { signal: input.signal } : {}),
                    }),
                })
                activeImplModel = repairRes.response.model
                stages.push({
                  role: 'repair',
                  model: repairRes.response.model,
                  attempts: repairRes.response.attempts,
                  reusedFromCheckpoint: false,
                  ...(repairRes.response.usage?.totalTokens !== undefined
                    ? { totalTokens: repairRes.response.usage.totalTokens }
                    : {}),
                  ...(repairRes.response.usage?.estimatedCostUsd !== undefined
                    ? { estimatedCostUsd: repairRes.response.usage.estimatedCostUsd }
                    : {}),
                })
                if (repairRes.data.instructionMarkdown) {
                  requirements = {
                    ...requirements,
                    instructionMarkdown: repairRes.data.instructionMarkdown,
                  }
                }
                if (repairRes.data.fileUpdates.length > 0) {
                  implPlan = { ...implPlan, fileUpdates: repairRes.data.fileUpdates }
                }
                if (repairRes.data.testFiles.length > 0) {
                  testsPlan = { ...testsPlan, testFiles: repairRes.data.testFiles }
                }
                await saveCandidateCheckpoint({
                  ...candCp,
                  repairHistory: [
                    ...candCp.repairHistory,
                    {
                      attempt: repairAttempts,
                      category: classified.category,
                      diagnosis: repairRes.data.diagnosis,
                      timestamp: new Date().toISOString(),
                    },
                  ],
                })
                continue
              }
              const valEnvelope = createStageEnvelope({
                runId,
                sourceRepo: input.sourceRepo,
                baseCommit: snapshot.actualCommit,
                stage: 'validation',
                inputHash: pkgEnvelope.outputHash,
                providerId: 'harbor',
                model: 'harbor',
                promptVersion: TASK_FACTORY_PROMPT_VERSION,
                data: {
                  validated: false,
                  repairAttempts,
                  nopPassed: false,
                  nopReward: null,
                  oraclePassed: false,
                  oracleReward: null,
                  ...(rejectionReason !== undefined ? { rejectionReason } : {}),
                },
              })
              await saveCandidateCheckpoint({ ...candCp, validation: valEnvelope })
              regeneratedStages.push(`${candidate.slug}:validation`)
              break
            }

            emitProgress(
              'checking_regressions',
              `Running Harbor nop and oracle validation for "${candidate.slug}".`,
              candidate.slug,
            )
            const [nop, oracle] = await validator.runBothChecks(packagePath, {
              ...(input.signal !== undefined ? { signal: input.signal } : {}),
            })
            nopResult = nop
            oracleResult = oracle

            if (nop.passed && oracle.passed) {
              validated = true
              rejectionReason = undefined
              const valEnvelope = createStageEnvelope({
                runId,
                sourceRepo: input.sourceRepo,
                baseCommit: snapshot.actualCommit,
                stage: 'validation',
                inputHash: pkgEnvelope.outputHash,
                providerId: 'harbor',
                model: 'harbor',
                promptVersion: TASK_FACTORY_PROMPT_VERSION,
                data: {
                  validated: true,
                  repairAttempts,
                  nopPassed: nop.passed,
                  nopReward: nop.reward,
                  oraclePassed: oracle.passed,
                  oracleReward: oracle.reward,
                },
              })
              await saveCandidateCheckpoint({ ...candCp, validation: valEnvelope })
              regeneratedStages.push(`${candidate.slug}:validation`)
              emitProgress(
                'completed_task',
                `Validated "${candidate.slug}" cleanly (nop=0.0, oracle=1.0).`,
                candidate.slug,
              )
              break
            }

            const classified = classifyHarborValidationFailure({ nopResult, oracleResult })
            rejectionReason = classified?.summary ?? 'Validation did not achieve nop=0.0 and oracle=1.0.'

            if (!classified || !classified.repairable || attempt >= maxRepairAttempts) {
              const valEnvelope = createStageEnvelope({
                runId,
                sourceRepo: input.sourceRepo,
                baseCommit: snapshot.actualCommit,
                stage: 'validation',
                inputHash: pkgEnvelope.outputHash,
                providerId: 'harbor',
                model: 'harbor',
                promptVersion: TASK_FACTORY_PROMPT_VERSION,
                data: {
                  validated: false,
                  repairAttempts,
                  nopPassed: nop.passed,
                  nopReward: nop.reward,
                  oraclePassed: oracle.passed,
                  oracleReward: oracle.reward,
                  ...(rejectionReason !== undefined ? { rejectionReason } : {}),
                },
              })
              await saveCandidateCheckpoint({ ...candCp, validation: valEnvelope })
              regeneratedStages.push(`${candidate.slug}:validation`)
              break
            }

            repairAttempts += 1
            emitProgress(
              'resolving_failures',
              `Classifying "${classified.category}" (target=${classified.recommendedTarget}) and running bounded repair (${repairAttempts}/${maxRepairAttempts}) for "${candidate.slug}".`,
              candidate.slug,
            )
            if (executionBackend === 'agent' && codingAgent) {
              if (classified.recommendedTarget === 'tests') {
                const verifierRes = await runAgentTestAuthoringRole({
                  agent: codingAgent,
                  ledger: durableLedger,
                  runId,
                  snapshot,
                  candidate,
                  requirements,
                  failureFeedback: `${classified.summary}\n${classified.excerpt}`,
                  ...(input.model !== undefined ? { model: input.model } : {}),
                  ...(input.agentMaxTurns !== undefined ? { maxTurns: input.agentMaxTurns } : {}),
                  ...(input.agentTimeoutMs !== undefined ? { timeoutMs: input.agentTimeoutMs } : {}),
                  ...(input.signal !== undefined ? { signal: input.signal } : {}),
                })
                testsPlan = verifierRes.data
                const recheck = await verifyGeneratedTestsLocally(testsPlan, snapshot)
                if (!recheck.valid) {
                  throw new Error(
                    `Regenerated verifier failed local preflight: ${recheck.errors.join('; ')}`,
                  )
                }
                for (const tf of testsPlan.testFiles) {
                  verifierArtifactHashes[`tests/${tf.testFileName}`] = computeSha256(tf.content)
                }
                const updatedTestsEnv = createStageEnvelope({
                  runId,
                  sourceRepo: input.sourceRepo,
                  baseCommit: snapshot.actualCommit,
                  stage: 'test_generation',
                  inputHash: testsInputHash,
                  providerId: codingAgent.id,
                  model: verifierRes.agentResult.reportedModels[0] ?? activeModel,
                  promptVersion: TASK_FACTORY_PROMPT_VERSION,
                  data: testsPlan,
                })
                await saveCandidateCheckpoint({
                  ...candCp,
                  tests: updatedTestsEnv,
                  verifierChangeReasons: [
                    ...(candCp.verifierChangeReasons ?? []),
                    `[repair ${repairAttempts}] ${classified.category}: ${classified.summary}`,
                  ],
                  repairHistory: [
                    ...candCp.repairHistory,
                    {
                      attempt: repairAttempts,
                      category: classified.category,
                      diagnosis: `Regenerated verifier via ${codingAgent.id}: ${classified.summary}`,
                      timestamp: new Date().toISOString(),
                    },
                  ],
                })
                stages.push({
                  role: 'repair',
                  model: verifierRes.agentResult.reportedModels[0] ?? activeModel,
                  attempts: 1,
                  reusedFromCheckpoint: false,
                })
              } else {
                const implRepairRes = await runAgentReferenceImplementationRole({
                  agent: codingAgent,
                  ledger: durableLedger,
                  runId,
                  snapshot,
                  candidate,
                  requirements,
                  blockedVerifierPaths: testsPlan.testFiles.map((t) => t.repoRelativeDestinationPath),
                  failureFeedback: `${classified.summary}\n${classified.excerpt}`,
                  ...(input.model !== undefined ? { model: input.model } : {}),
                  ...(input.agentMaxTurns !== undefined ? { maxTurns: input.agentMaxTurns } : {}),
                  ...(input.agentTimeoutMs !== undefined ? { timeoutMs: input.agentTimeoutMs } : {}),
                  ...(input.signal !== undefined ? { signal: input.signal } : {}),
                })
                activeImplModel = implRepairRes.agentResult.reportedModels[0] ?? activeImplModel
                activeVerifiedPatch = implRepairRes.patch
                implPlan = implRepairRes.data
                await saveCandidateCheckpoint({
                  ...candCp,
                  verifiedSolutionPatch: implRepairRes.patch,
                  repairHistory: [
                    ...candCp.repairHistory,
                    {
                      attempt: repairAttempts,
                      category: classified.category,
                      diagnosis: implRepairRes.data.summary,
                      timestamp: new Date().toISOString(),
                    },
                  ],
                })
                stages.push({
                  role: 'repair',
                  model: activeImplModel,
                  attempts: 1,
                  reusedFromCheckpoint: false,
                })
              }
            } else {
              const repairRes = await runWithBoundedModelFallback({
                provider,
                primaryModel: activeImplModel,
                fallbackModels: [activeModel, ...fallbackModels],
                freeTierOnly,
                onFallbackSwitch: (fromModel, toModel) => {
                  emitProgress(
                    'resolving_failures',
                    `Switching repair model from "${fromModel}" to "${toModel}" after transient error.`,
                    candidate.slug,
                  )
                },
                invoke: (modelId, maxAttempts) =>
                  runBoundedRepairStage({
                    provider,
                    model: modelId,
                    mode,
                    snapshot,
                    requirements,
                    currentImplementation: implPlan,
                    currentTests: testsPlan,
                    failure: classified,
                    ...(maxAttempts !== undefined ? { maxAttempts } : {}),
                    ...(input.signal !== undefined ? { signal: input.signal } : {}),
                  }),
              })
              activeImplModel = repairRes.response.model
              stages.push({
                role: 'repair',
                model: repairRes.response.model,
                attempts: repairRes.response.attempts,
                reusedFromCheckpoint: false,
                ...(repairRes.response.usage?.totalTokens !== undefined
                  ? { totalTokens: repairRes.response.usage.totalTokens }
                  : {}),
                ...(repairRes.response.usage?.estimatedCostUsd !== undefined
                  ? { estimatedCostUsd: repairRes.response.usage.estimatedCostUsd }
                  : {}),
              })
              if (repairRes.data.fileUpdates.length > 0 && classified.recommendedTarget !== 'tests') {
                activeVerifiedPatch = undefined
                implPlan = { ...implPlan, fileUpdates: repairRes.data.fileUpdates }
              }
              const nextReasons = [...(candCp.verifierChangeReasons ?? [])]
              if (repairRes.data.testFiles.length > 0 && classified.recommendedTarget !== 'solution') {
                testsPlan = { ...testsPlan, testFiles: repairRes.data.testFiles }
                for (const tf of testsPlan.testFiles) {
                  verifierArtifactHashes[`tests/${tf.testFileName}`] = computeSha256(tf.content)
                }
                nextReasons.push(`[repair ${repairAttempts}] ${classified.category}: ${repairRes.data.diagnosis}`)
              }
              if (repairRes.data.instructionMarkdown) {
                requirements = {
                  ...requirements,
                  instructionMarkdown: repairRes.data.instructionMarkdown,
                }
              }
              await saveCandidateCheckpoint({
                ...candCp,
                verifierChangeReasons: nextReasons,
                repairHistory: [
                  ...candCp.repairHistory,
                  {
                    attempt: repairAttempts,
                    category: classified.category,
                    diagnosis: repairRes.data.diagnosis,
                    timestamp: new Date().toISOString(),
                  },
                ],
              })
            }
          }

          // Run critical review after Harbor validation passes if request capacity remains
          if (validated && mode !== 'quick' && !(executionBackend === 'agent' && codingAgent)) {
            const budgetSnap = budgetTracker.snapshot()
            const reviewInputHash = canonicalHash({
              requirementsOutputHash: reqEnvelope.outputHash,
              testsOutputHash: testsEnvelope.outputHash,
              implementationOutputHash: canonicalHash(implPlan),
              mode,
              promptVersion: TASK_FACTORY_PROMPT_VERSION,
            })
            if (isEnvelopeReusable(candCp.criticalReview, reviewInputHash)) {
              stages.push(envelopeToProvenance('critical_review', candCp.criticalReview, true))
              reusedStages.push(`${candidate.slug}:critical_review`)
            } else if (budgetSnap.requestsUsed < budgetSnap.maxRequests) {
              try {
                const reviewRes = await runCriticalReviewStage({
                  provider,
                  model: activeImplModel,
                  mode,
                  requirements,
                  tests: testsPlan,
                  implementation: implPlan,
                  ...(input.signal !== undefined ? { signal: input.signal } : {}),
                })
                const reviewEnvelope = createStageEnvelope({
                  runId,
                  sourceRepo: input.sourceRepo,
                  baseCommit: snapshot.actualCommit,
                  stage: 'critical_review',
                  inputHash: reviewInputHash,
                  providerId: provider.id,
                  model: reviewRes.response.model,
                  promptVersion: TASK_FACTORY_PROMPT_VERSION,
                  ...(reviewRes.response.usage !== undefined ? { usage: reviewRes.response.usage } : {}),
                  data: reviewRes.data,
                })
                await saveCandidateCheckpoint({ ...candCp, criticalReview: reviewEnvelope })
                stages.push(
                  envelopeToProvenance('critical_review', reviewEnvelope, false, reviewRes.response.attempts),
                )
                regeneratedStages.push(`${candidate.slug}:critical_review`)
              } catch {
                // Post-validation critical review is advisory and must not discard a validated Harbor task
              }
            }
          }

          const taskEntry: GeneratedTask = {
            slug: candidate.slug,
            title: requirements.title,
            category: candidate.category,
            featureSpec: requirements.instructionMarkdown,
            affectedBehaviors: testsPlan.failToPassIdentifiers,
            targetFiles: candidate.targetFiles,
            regressionTests: testsPlan.passToPassTestFiles,
            validated: validated && !input.skipHarborValidation,
            acceptanceStatus: validated ? 'accepted' : 'rejected',
            outcomeClassification: validated ? 'accepted' : 'verifier_failed',
            repairAttempts,
            packagePath,
            provenance: {
              runId,
              promptTemplateVersion: TASK_FACTORY_PROMPT_VERSION,
              executionBackend,
              ...(codingAgent !== undefined ? { agentId: codingAgent.id } : {}),
              providerId: provider.id,
              model: activeModel,
              mode,
              sourceRepo: input.sourceRepo,
              baseCommit: input.baseCommit,
              generatedAt: new Date().toISOString(),
              solutionPatchHash,
              verifierArtifactHashes,
              ...(candCp.verifierChangeReasons && candCp.verifierChangeReasons.length > 0
                ? { verifierChangeReasons: candCp.verifierChangeReasons }
                : {}),
              stages,
            },
            ...(rejectionReason !== undefined ? { rejectionReason } : {}),
            ...(nopResult !== undefined ? { nopResult } : {}),
            ...(oracleResult !== undefined ? { oracleResult } : {}),
          }

          if (validated) {
            await saveCandidateCheckpoint({
              ...candCp,
              outcomeStatus: 'accepted',
            })
            acceptedTasks.push(taskEntry)
          } else {
            await saveCandidateCheckpoint({
              ...candCp,
              outcomeStatus: 'verifier_failed',
              ...(rejectionReason !== undefined ? { outcomeReason: rejectionReason } : {}),
            })
            rejectedTasks.push(taskEntry)
          }
        } catch (err) {
          const pause = classifyPauseError(err)
          if (pause) {
            runStatus = pause.status
            pauseReason = pause.reason
            checkpointState = {
              ...checkpointState,
              status: pause.status,
              pauseReason: pause.reason,
            }
            await checkpointStore.save(checkpointState)
            emitProgress('paused', pause.reason, candidate.slug)
            break
          }

          const msg = err instanceof Error ? err.message : String(err)
          const failureInfo = classifyCandidateFailure(err)
          await saveCandidateCheckpoint({
            ...candCp,
            outcomeStatus: failureInfo.classification,
            outcomeReason: msg,
          })
          const failedOrDeferredEntry: GeneratedTask = {
            slug: candidate.slug,
            title: candCp.requirements?.data.title ?? candidate.title,
            category: candidate.category,
            featureSpec: candCp.requirements?.data.instructionMarkdown ?? candidate.rationale,
            affectedBehaviors: [],
            targetFiles: candidate.targetFiles,
            validated: false,
            acceptanceStatus: failureInfo.recoverable ? 'deferred_recoverable' : 'rejected',
            outcomeClassification: failureInfo.classification,
            rejectionReason: msg,
            repairAttempts,
          }
          if (failureInfo.recoverable) {
            deferredTasks.push(failedOrDeferredEntry)
          } else {
            rejectedTasks.push(failedOrDeferredEntry)
          }
          if (
            err instanceof NormalizedProviderError &&
            (err.code === 'invalid_credentials' || err.code === 'cancelled')
          ) {
            break
          }
        }
      }

      if (runStatus === 'completed') {
        checkpointState = { ...checkpointState, status: 'completed' }
        delete checkpointState.pauseReason
        await checkpointStore.save(checkpointState)
      }

      const diversity = evaluateTaskDiversity(acceptedTasks)

      const result: TaskFactoryOutput = {
        runId,
        resumed,
        status: runStatus,
        ...(pauseReason !== undefined ? { pauseReason } : {}),
        checkpointStatePath: checkpointStore.stateFilePath,
        reusedStages,
        regeneratedStages,
        promptTemplateVersion: TASK_FACTORY_PROMPT_VERSION,
        sourceRepo: input.sourceRepo,
        baseCommit: input.baseCommit,
        durationMs: Date.now() - startedAt,
        contextSources: Object.keys(snapshot.sampleExcerpts),
        discoveredCandidates,
        tasks: acceptedTasks,
        rejectedTasks,
        deferredTasks,
        progressEvents,
        generatedAt: new Date().toISOString(),
        validatedCount: acceptedTasks.filter((t) => t.validated).length,
        budget: budgetTracker.snapshot(),
        diversity,
        evidenceReportPath,
      }

      await writeFile(evidenceReportPath, JSON.stringify(result, null, 2) + '\n', 'utf8')
      return result
    } finally {
      await campaignLock.release()
    }
  }

  private resolveAgent(agentId: string): CodingAgentAdapter {
    if (this.deps.agentAdapter && this.deps.agentAdapter.id === agentId) {
      return this.deps.agentAdapter
    }
    const fromRegistry = this.deps.agentRegistry?.get(agentId)
    if (fromRegistry) {
      return fromRegistry
    }
    if (this.deps.agentAdapter) {
      return this.deps.agentAdapter
    }
    if (agentId === 'gemini-cli') {
      return new GeminiCliAdapter()
    }
    throw new Error(`No coding agent adapter registered for "${agentId}".`)
  }

  private resolveProvider(providerId: string): IntelligenceProvider {
    if (this.deps.provider && this.deps.provider.id === providerId) {
      return this.deps.provider
    }
    const fromRegistry = this.deps.providerRegistry?.get(providerId)
    if (fromRegistry) {
      return fromRegistry
    }
    if (this.deps.provider) {
      return this.deps.provider
    }
    throw new Error(
      `No configured provider found for "${providerId}". Pass a provider via TaskFactoryDependencies.`,
    )
  }
}
