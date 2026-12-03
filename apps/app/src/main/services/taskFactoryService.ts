import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { ExecutionBudgetTracker } from '@ownward/core'
import { deriveCampaignKey } from '@ownward/core/node'
import { GeminiProvider } from '@ownward/providers'
import { TaskFactory } from '@ownward/task-factory'
import type {
  CampaignBudgetSnapshot,
  TaskFactoryProgressPayload,
  TaskFactoryRunConfig,
  TaskFactoryRunSummary,
} from '../../shared/ipc/bridge'

export interface TaskFactoryEngineHost {
  readonly getProviderApiKey: (providerId: string) => Promise<string | null>
  readonly defaultCampaignRoot?: string
}

export class DesktopTaskFactoryService {
  private readonly activeControllers = new Map<string, AbortController>()

  constructor(private readonly host: TaskFactoryEngineHost) {}

  private resolveCampaignDir(sourceRepo: string, baseCommit: string): {
    campaignKey: string
    campaignDir: string
  } {
    const campaignKey = deriveCampaignKey({ sourceRepo, baseCommit })
    const root = this.host.defaultCampaignRoot ?? join(process.cwd(), '.local', 'campaigns')
    return { campaignKey, campaignDir: join(root, campaignKey) }
  }

  async getBudgetStatus(params: {
    readonly repositoryPath: string
    readonly baseCommit: string
    readonly sourceRepo?: string
    readonly outputDir?: string
    readonly runId?: string
  }): Promise<CampaignBudgetSnapshot> {
    const sourceRepo = params.sourceRepo ?? params.repositoryPath
    const { campaignKey, campaignDir } = this.resolveCampaignDir(sourceRepo, params.baseCommit)
    const ledgerPath = join(campaignDir, 'campaign-ledger.json')
    const lockPath = join(campaignDir, 'active.lock')

    let authorizedCumulativeMaxRequests = 0
    let requestsUsed = 0
    let estimatedCostUsd = 0
    let authorizedCumulativeMaxCostUsd: number | undefined

    if (existsSync(ledgerPath)) {
      const raw = JSON.parse(await readFile(ledgerPath, 'utf8')) as {
        authorizedCumulativeMaxRequests?: number
        requestsUsed?: number
        estimatedCostUsd?: number
        authorizedCumulativeMaxCostUsd?: number
      }
      authorizedCumulativeMaxRequests = raw.authorizedCumulativeMaxRequests ?? 0
      requestsUsed = raw.requestsUsed ?? 0
      estimatedCostUsd = raw.estimatedCostUsd ?? 0
      authorizedCumulativeMaxCostUsd = raw.authorizedCumulativeMaxCostUsd
    }

    const checkpointRunId = params.runId ?? 'desktop-run'
    const checkpointExists = Boolean(
      params.outputDir &&
        existsSync(join(resolve(params.outputDir), 'checkpoints', checkpointRunId, 'checkpoint-state.json')),
    )

    return {
      campaignDir,
      campaignKey,
      authorizedCumulativeMaxRequests,
      requestsUsed,
      remainingRequests: Math.max(0, authorizedCumulativeMaxRequests - requestsUsed),
      estimatedCostUsd,
      ...(authorizedCumulativeMaxCostUsd !== undefined ? { authorizedCumulativeMaxCostUsd } : {}),
      activeLockPresent: existsSync(lockPath),
      checkpointExists,
      ...(checkpointExists ? { checkpointRunId } : {}),
    }
  }

  async startRun(
    config: TaskFactoryRunConfig,
    onProgress: (event: TaskFactoryProgressPayload) => void,
    factoryOverride?: {
      run: (input: Parameters<TaskFactory['run']>[0]) => ReturnType<TaskFactory['run']>
    },
  ): Promise<TaskFactoryRunSummary> {
    if (!config.explicitlyApproved) {
      throw new Error('Explicit user approval is required before starting Task Factory generation.')
    }
    if (this.activeControllers.has(config.runId)) {
      throw new Error(`Task Factory run "${config.runId}" is already active.`)
    }

    const controller = new AbortController()
    this.activeControllers.set(config.runId, controller)

    try {
      let runner = factoryOverride
      if (!runner) {
        const apiKey = await this.host.getProviderApiKey('gemini')
        if (!apiKey) {
          throw new Error('No Gemini API key configured. Connect your provider in Onboarding first.')
        }
        const provider = new GeminiProvider({ apiKey })
        const budgetTracker = new ExecutionBudgetTracker({
          maxRequests: config.maxRequests,
          ...(config.maxCostUsd !== undefined ? { maxEstimatedCostUsd: config.maxCostUsd } : {}),
        })
        runner = new TaskFactory({ provider, budgetTracker })
      }

      const { campaignDir } = this.resolveCampaignDir(config.sourceRepo, config.baseCommit)

      const result = await runner.run({
        repositoryPath: resolve(config.repositoryPath),
        baseCommit: config.baseCommit,
        sourceRepo: config.sourceRepo,
        runId: config.runId,
        campaignDir,
        resume: config.resume === true,
        taskCount: config.taskCount,
        outputDir: resolve(config.outputDir),
        providerId: 'gemini',
        ...(config.model !== undefined ? { model: config.model } : {}),
        mode: config.mode,
        budget: {
          maxRequests: config.maxRequests,
          ...(config.maxCostUsd !== undefined ? { maxCostUsd: config.maxCostUsd } : {}),
        },
        ...(config.maxRepairAttempts !== undefined
          ? { maxRepairAttempts: config.maxRepairAttempts }
          : {}),
        skipHarborValidation: config.skipHarborValidation === true,
        signal: controller.signal,
        onProgress: (evt) => {
          onProgress({
            runId: config.runId,
            stage: evt.stage,
            ...(evt.taskSlug !== undefined ? { taskSlug: evt.taskSlug } : {}),
            message: evt.message,
            timestamp: new Date().toISOString(),
          })
        },
      })

      return {
        runId: result.runId,
        status: result.status,
        validatedCount: result.validatedCount,
        rejectedCount: result.rejectedTasks.length,
        resumed: result.resumed,
        outputDir: resolve(config.outputDir),
        requestsUsed: result.budget.requestsUsed,
        estimatedCostUsd: result.budget.estimatedCostUsd,
      }
    } finally {
      this.activeControllers.delete(config.runId)
    }
  }

  cancelRun(runId: string): { readonly cancelled: boolean } {
    const controller = this.activeControllers.get(runId)
    if (!controller) {
      return { cancelled: false }
    }
    controller.abort()
    return { cancelled: true }
  }
}
