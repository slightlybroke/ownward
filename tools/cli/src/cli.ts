import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import {
  AgyCliAdapter,
  CodingAgentRegistry,
  GeminiCliAdapter,
  captureAndVerifyWorkspaceChanges,
  createIsolatedAgentWorkspace,
  type AgentRole,
} from '@ownward/agents'
import {
  DEFAULT_BALANCED_MAX_REQUESTS,
  ExecutionBudgetTracker,
  NormalizedProviderError,
  createStructuredSpec,
  redactSensitiveText,
  type IntelligenceMode,
  type IntelligenceProvider,
  type PriorBudgetAccounting,
} from '@ownward/core'
import {
  DurableCampaignLedger,
  deriveCampaignKey,
  resolveDefaultCampaignDir,
} from '@ownward/core/node'
import {
  GEMINI_RECOMMENDED_MODELS,
  GeminiProvider,
  getGeminiPrivacyNotice,
  resolveGeminiCliCredential,
  type GeminiModelListOutcome,
} from '@ownward/providers'
import * as z from 'zod'

export interface CliIo {
  readonly stdout: (chunk: string) => void
  readonly stderr: (chunk: string) => void
}

export interface CliEnvironment {
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly dotEnvPath?: string
  readonly campaignStoreRoot?: string
  readonly agentRegistry?: CodingAgentRegistry
  readonly providerFactory?: (params: {
    readonly apiKey: string
    readonly defaultModel?: string
    readonly budgetTracker?: ExecutionBudgetTracker
  }) => IntelligenceProvider & {
    listModelsDetailed?: (options?: { readonly refresh?: boolean }) => Promise<GeminiModelListOutcome>
  }
}

const DEFAULT_IO: CliIo = {
  stdout: (chunk) => process.stdout.write(chunk),
  stderr: (chunk) => process.stderr.write(chunk),
}

export async function runCli(
  argv: readonly string[],
  io: CliIo = DEFAULT_IO,
  envConfig: CliEnvironment = {},
): Promise<number> {
  try {
    const { values, positionals } = parseArgs({
      args: [...argv],
      options: {
        repo: { type: 'string' },
        'repo-url': { type: 'string', default: 'https://github.com/colinhacks/zod' },
        'source-repo': { type: 'string' },
        commit: { type: 'string' },
        output: { type: 'string' },
        out: { type: 'string', default: '.local/evaluation/harbor-runs' },
        report: { type: 'string' },
        mode: { type: 'string' },
        count: { type: 'string', default: '5' },
        provider: { type: 'string', default: 'gemini' },
        model: { type: 'string' },
        'test-model': { type: 'string' },
        'impl-model': { type: 'string' },
        'fallback-model': { type: 'string' },
        'free-tier-only': { type: 'boolean', default: false },
        'max-requests': { type: 'string' },
        'max-cost': { type: 'string' },
        'max-repairs': { type: 'string' },
        'run-id': { type: 'string' },
        'campaign-dir': { type: 'string' },
        'authorize-additional-requests': { type: 'string' },
        'authorization-reason': { type: 'string' },
        'execution-backend': { type: 'string' },
        agent: { type: 'string', default: 'gemini-cli' },
        role: { type: 'string' },
        prompt: { type: 'string' },
        'authorize-agent-sessions': { type: 'string' },
        'agent-max-turns': { type: 'string' },
        'agent-timeout-ms': { type: 'string' },
        resume: { type: 'boolean', default: false },
        'prior-ledger': { type: 'string' },
        'dry-run': { type: 'boolean', default: false },
        'load-dotenv': { type: 'boolean', default: false },
        'exclude-slugs': { type: 'string' },
        refresh: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
      allowPositionals: true,
      strict: false,
    })

    const command = positionals[0]
    if (values.help === true || command === undefined) {
      printHelp(io)
      return 0
    }

    switch (command) {
      case 'harbor':
        return await runHarborCommand(positionals.slice(1), values, io)
      case 'provider':
        return await runProviderCommand(positionals.slice(1), values, io, envConfig)
      case 'models':
        return await runModelsCommand(positionals.slice(1), values, io, envConfig)
      case 'agents':
        return await runAgentsCommand(positionals.slice(1), values, io, envConfig)
      case 'task-factory':
        return await runTaskFactory(values, io, envConfig)
      default:
        io.stderr(`Unknown command: ${command}\n`)
        printHelp(io)
        return 1
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    io.stderr(redactSensitiveText(msg) + '\n')
    return 1
  }
}

async function runHarborCommand(
  subPositionals: string[],
  opts: Record<string, string | boolean | string[] | undefined>,
  io: CliIo,
): Promise<number> {
  const sub = subPositionals[0]
  const outBase = resolve(
    typeof opts['out'] === 'string' ? opts['out'] : '.local/evaluation/harbor-runs',
  )
  const { HarborValidator } = await import('@ownward/harbor')
  const validator = new HarborValidator(outBase)

  switch (sub) {
    case 'doctor': {
      const diag = await validator.diagnoseEnvironment()
      io.stdout(JSON.stringify(diag, null, 2) + '\n')
      return diag.errors.length === 0 ? 0 : 1
    }
    case 'lint': {
      const taskDir = subPositionals[1]
      if (!taskDir) {
        io.stderr('Error: task directory argument is required: ownward harbor lint <taskDir>\n')
        return 1
      }
      const findings = await validator.lint(taskDir)
      io.stdout(JSON.stringify(findings, null, 2) + '\n')
      return findings.length === 0 ? 0 : 1
    }
    case 'run': {
      const taskDir = subPositionals[1]
      if (!taskDir) {
        io.stderr('Error: task directory argument is required: ownward harbor run <taskDir>\n')
        return 1
      }
      const mode = typeof opts['mode'] === 'string' ? opts['mode'] : 'both'
      if (mode === 'nop' || mode === 'oracle') {
        const result = await validator.validate(taskDir, mode)
        io.stdout(JSON.stringify(result, null, 2) + '\n')
        return result.passed ? 0 : 1
      }
      if (mode === 'both') {
        const [nop, oracle] = await validator.runBothChecks(taskDir)
        io.stdout(JSON.stringify({ nop, oracle }, null, 2) + '\n')
        return nop.passed && oracle.passed ? 0 : 1
      }
      io.stderr(`Invalid --mode "${mode}": expected nop, oracle, or both\n`)
      return 1
    }
    case 'validate': {
      const taskDir = subPositionals[1]
      if (!taskDir) {
        io.stderr('Error: task directory argument is required: ownward harbor validate <taskDir>\n')
        return 1
      }
      const repoUrl =
        typeof opts['repo-url'] === 'string' ? opts['repo-url'] : 'https://github.com/colinhacks/zod'
      const commit = typeof opts['commit'] === 'string' ? opts['commit'] : 'unknown'
      const [nopResult, oracleResult] = await validator.runBothChecks(taskDir)
      const report = await validator.generateReport({
        taskDir,
        repositoryUrl: repoUrl,
        baseCommit: commit,
        nopResult,
        oracleResult,
      })
      const json = JSON.stringify(report, null, 2) + '\n'
      if (typeof opts['report'] === 'string') {
        const reportPath = resolve(opts['report'])
        await mkdir(dirname(reportPath), { recursive: true })
        await writeFile(reportPath, json, 'utf8')
      }
      io.stdout(json)
      return nopResult.passed && oracleResult.passed && report.lintFindings.length === 0 ? 0 : 1
    }
    default:
      io.stderr(`Unknown harbor subcommand: ${sub ?? '(missing)'}\n`)
      printHelp(io)
      return 1
  }
}

function assertSupportedProvider(opts: Record<string, string | boolean | string[] | undefined>): string {
  const providerId = typeof opts['provider'] === 'string' ? opts['provider'] : 'gemini'
  if (providerId !== 'gemini') {
    throw new Error(`Unsupported provider "${providerId}". Supported providers: gemini.`)
  }
  return providerId
}

function createProvider(
  envConfig: CliEnvironment,
  params: {
    readonly apiKey: string
    readonly defaultModel?: string
    readonly budgetTracker?: ExecutionBudgetTracker
  },
) {
  if (envConfig.providerFactory) {
    return envConfig.providerFactory(params)
  }
  return new GeminiProvider(params)
}

async function runProviderCommand(
  subPositionals: string[],
  opts: Record<string, string | boolean | string[] | undefined>,
  io: CliIo,
  envConfig: CliEnvironment,
): Promise<number> {
  assertSupportedProvider(opts)
  const sub = subPositionals[0]
  const loadDotEnv = opts['load-dotenv'] === true
  const cred = resolveGeminiCliCredential({
    ...(envConfig.env !== undefined ? { env: envConfig.env } : {}),
    loadLocalDotEnv: loadDotEnv,
    ...(envConfig.dotEnvPath !== undefined ? { dotEnvPath: envConfig.dotEnvPath } : {}),
  })

  switch (sub) {
    case 'status': {
      io.stdout(
        JSON.stringify(
          {
            providerId: 'gemini',
            credential: cred.status,
            recommendedModels: GEMINI_RECOMMENDED_MODELS,
            privacyNotice: getGeminiPrivacyNotice(cred.status.billingTier),
          },
          null,
          2,
        ) + '\n',
      )
      return cred.status.configured ? 0 : 1
    }
    case 'smoke-test': {
      if (!cred.apiKey) {
        io.stderr('Error: No Gemini credential found. Set GEMINI_API_KEY or pass --load-dotenv.\n')
        return 1
      }
      const modelId =
        typeof opts['model'] === 'string'
          ? opts['model']
          : (GEMINI_RECOMMENDED_MODELS[0] ?? 'gemini-4-hydrogen')

      const campaignDir =
        typeof opts['campaign-dir'] === 'string'
          ? resolve(opts['campaign-dir'])
          : existsSync(resolve('.local/campaigns/48d011b59be6c73e20f76975/campaign-ledger.json'))
            ? resolve('.local/campaigns/48d011b59be6c73e20f76975')
            : undefined

      let budget: ExecutionBudgetTracker
      let durableLedger: DurableCampaignLedger | undefined
      if (campaignDir && existsSync(join(campaignDir, 'campaign-ledger.json'))) {
        durableLedger = new DurableCampaignLedger(campaignDir, {
          campaignKey: '48d011b59be6c73e20f76975',
          sourceRepo: 'colinhacks/zod',
          baseCommit: 'e8e206fa33ac5fe7ce20a2beb12d57b1cb3df653',
        })
        const ledgerState = await durableLedger.initializeOrLoad()
        const runId = typeof opts['run-id'] === 'string' ? opts['run-id'] : `smoke-test-${Date.now()}`
        budget = new ExecutionBudgetTracker({
          maxRequests: ledgerState.authorizedCumulativeMaxRequests,
          ...(ledgerState.authorizedCumulativeMaxCostUsd !== undefined
            ? { maxEstimatedCostUsd: ledgerState.authorizedCumulativeMaxCostUsd }
            : {}),
          durableCampaign: {
            ledger: durableLedger,
            runId,
          },
        })
        budget.syncFromLedger(ledgerState)
      } else {
        budget = new ExecutionBudgetTracker({ maxRequests: 1, maxEstimatedCostUsd: 0.05 })
      }

      const provider = createProvider(envConfig, {
        apiKey: cred.apiKey,
        defaultModel: modelId,
        budgetTracker: budget,
      })

      const SmokeSchema = z.object({
        status: z.literal('ok'),
        provider: z.literal('gemini'),
        echo: z.string().min(2).max(40),
      })

      try {
        const response = await provider.complete({
          model: modelId,
          mode: 'quick',
          role: 'plain_language_explanation',
          maxTokens: 256,
          allowReasoningFallback: false,
          retryPolicy: { maxAttempts: 1, initialDelayMs: 1000, maxDelayMs: 1000 },
          responseSchema: createStructuredSpec('CheckpointASmoke', SmokeSchema),
          prompt: 'Return JSON with status="ok", provider="gemini", and echo="ownward-smoke-test".',
        })

        const finalLedgerState = durableLedger ? await durableLedger.initializeOrLoad() : undefined
        io.stdout(
          JSON.stringify(
            {
              credentialSource: cred.status.source,
              model: response.model,
              finishReason: response.finishReason,
              attempts: response.attempts,
              durationMs: response.durationMs,
              parsed: response.parsed,
              usage: response.usage,
              budget: budget.snapshot(),
              ...(finalLedgerState
                ? {
                    campaignLedger: {
                      requestsUsed: finalLedgerState.requestsUsed,
                      authorizedCumulativeMaxRequests: finalLedgerState.authorizedCumulativeMaxRequests,
                      estimatedCostUsd: finalLedgerState.estimatedCostUsd,
                      authorizedCumulativeMaxCostUsd: finalLedgerState.authorizedCumulativeMaxCostUsd,
                      lastReservation: finalLedgerState.reservations[finalLedgerState.reservations.length - 1],
                    },
                  }
                : {}),
            },
            null,
            2,
          ) + '\n',
        )
        return 0
      } catch (err) {
        const finalLedgerState = durableLedger ? await durableLedger.initializeOrLoad() : undefined
        const normalized = err instanceof NormalizedProviderError ? err : undefined
        io.stderr(
          JSON.stringify(
            {
              error: true,
              code: normalized?.code ?? 'unknown_error',
              httpStatus: normalized?.httpStatus,
              message: redactSensitiveText(err instanceof Error ? err.message : String(err)),
              budget: budget.snapshot(),
              ...(finalLedgerState
                ? {
                    campaignLedger: {
                      requestsUsed: finalLedgerState.requestsUsed,
                      authorizedCumulativeMaxRequests: finalLedgerState.authorizedCumulativeMaxRequests,
                      estimatedCostUsd: finalLedgerState.estimatedCostUsd,
                      authorizedCumulativeMaxCostUsd: finalLedgerState.authorizedCumulativeMaxCostUsd,
                      lastReservation: finalLedgerState.reservations[finalLedgerState.reservations.length - 1],
                    },
                  }
                : {}),
            },
            null,
            2,
          ) + '\n',
        )
        return 1
      }
    }
    default:
      io.stderr(`Unknown provider subcommand: ${sub ?? '(missing)'}\n`)
      printHelp(io)
      return 1
  }
}

async function runModelsCommand(
  subPositionals: string[],
  opts: Record<string, string | boolean | string[] | undefined>,
  io: CliIo,
  envConfig: CliEnvironment,
): Promise<number> {
  assertSupportedProvider(opts)
  const sub = subPositionals[0]
  if (sub !== 'list') {
    io.stderr(`Unknown models subcommand: ${sub ?? '(missing)'}\n`)
    printHelp(io)
    return 1
  }

  const cred = resolveGeminiCliCredential({
    ...(envConfig.env !== undefined ? { env: envConfig.env } : {}),
    loadLocalDotEnv: opts['load-dotenv'] === true,
    ...(envConfig.dotEnvPath !== undefined ? { dotEnvPath: envConfig.dotEnvPath } : {}),
  })
  if (!cred.apiKey) {
    io.stderr('Error: No Gemini credential found. Set GEMINI_API_KEY or pass --load-dotenv.\n')
    return 1
  }

  const provider = createProvider(envConfig, { apiKey: cred.apiKey })
  const refresh = opts['refresh'] === true

  if (provider.listModelsDetailed) {
    const detailed = await provider.listModelsDetailed({ refresh })
    io.stdout(
      JSON.stringify(
        {
          credentialSource: cred.status.source,
          recommendedModels: GEMINI_RECOMMENDED_MODELS,
          pageRequests: detailed.pageRequests,
          refreshedAt: detailed.refreshedAt,
          count: detailed.models.length,
          models: detailed.models,
        },
        null,
        2,
      ) + '\n',
    )
    return 0
  }

  const models = (await provider.listModels?.({ refresh })) ?? []
  io.stdout(
    JSON.stringify(
      {
        credentialSource: cred.status.source,
        recommendedModels: GEMINI_RECOMMENDED_MODELS,
        count: models.length,
        models,
      },
      null,
      2,
    ) + '\n',
  )
  return 0
}

async function runTaskFactory(
  opts: Record<string, string | boolean | string[] | undefined>,
  io: CliIo,
  envConfig: CliEnvironment,
): Promise<number> {
  const { repo, commit, output, count, model } = opts

  if (typeof repo !== 'string' || typeof commit !== 'string' || typeof output !== 'string') {
    io.stderr('Error: --repo, --commit, and --output are required for task-factory\n')
    return 1
  }

  const taskCount = parseInt(typeof count === 'string' ? count : '5', 10)
  if (!Number.isInteger(taskCount) || taskCount < 1) {
    io.stderr('Error: --count must be a positive integer\n')
    return 1
  }

  const modeRaw = typeof opts['mode'] === 'string' ? opts['mode'] : 'balanced'
  if (modeRaw !== 'quick' && modeRaw !== 'balanced' && modeRaw !== 'thorough') {
    io.stderr(`Invalid --mode "${modeRaw}": expected quick, balanced, or thorough\n`)
    return 1
  }
  const intelligenceMode: IntelligenceMode = modeRaw
  const providerId = assertSupportedProvider(opts)

  if (typeof model === 'string' && model.trim().length === 0) {
    io.stderr('Error: --model must be a non-empty model identifier\n')
    return 1
  }

  let maxRequests = DEFAULT_BALANCED_MAX_REQUESTS * taskCount
  if (typeof opts['max-requests'] === 'string') {
    maxRequests = parseInt(opts['max-requests'], 10)
    if (!Number.isInteger(maxRequests) || maxRequests < 1) {
      io.stderr('Error: --max-requests must be a positive integer\n')
      return 1
    }
  }

  let maxEstimatedCostUsd: number | undefined
  if (typeof opts['max-cost'] === 'string') {
    maxEstimatedCostUsd = parseFloat(opts['max-cost'])
    if (!Number.isFinite(maxEstimatedCostUsd) || maxEstimatedCostUsd <= 0) {
      io.stderr('Error: --max-cost must be a positive number\n')
      return 1
    }
  }

  let maxRepairs: number | undefined
  if (typeof opts['max-repairs'] === 'string') {
    maxRepairs = parseInt(opts['max-repairs'], 10)
    if (!Number.isInteger(maxRepairs) || maxRepairs < 0) {
      io.stderr('Error: --max-repairs must be a non-negative integer\n')
      return 1
    }
  }

  if (opts['resume'] === true && (typeof opts['run-id'] !== 'string' || opts['run-id'].trim().length === 0)) {
    io.stderr('Error: --run-id is required when using --resume\n')
    return 1
  }

  let priorAccounting: PriorBudgetAccounting | undefined
  if (typeof opts['prior-ledger'] === 'string') {
    priorAccounting = await loadPriorBudgetAccounting(resolve(opts['prior-ledger']))
  }

  const cred = resolveGeminiCliCredential({
    ...(envConfig.env !== undefined ? { env: envConfig.env } : {}),
    loadLocalDotEnv: opts['load-dotenv'] === true,
    ...(envConfig.dotEnvPath !== undefined ? { dotEnvPath: envConfig.dotEnvPath } : {}),
  })
  if (!cred.apiKey) {
    io.stderr('Error: No Gemini credential found. Set GEMINI_API_KEY or pass --load-dotenv.\n')
    return 1
  }

  const repoUrl =
    typeof opts['repo-url'] === 'string' ? opts['repo-url'] : undefined
  const explicitSourceRepo =
    typeof opts['source-repo'] === 'string' ? opts['source-repo'] : undefined
  const sourceRepo = explicitSourceRepo ?? extractRepoId(repoUrl, repo)
  const runId = typeof opts['run-id'] === 'string' ? opts['run-id'] : `cli-${Date.now()}`

  let authorizeAdditionalRequests: number | undefined
  if (typeof opts['authorize-additional-requests'] === 'string') {
    authorizeAdditionalRequests = parseInt(opts['authorize-additional-requests'], 10)
    if (!Number.isInteger(authorizeAdditionalRequests) || authorizeAdditionalRequests < 1) {
      io.stderr('Error: --authorize-additional-requests must be a positive integer\n')
      return 1
    }
  }
  const authorizationReason =
    typeof opts['authorization-reason'] === 'string'
      ? opts['authorization-reason']
      : 'CLI explicit allowance extension'

  const campaignKey = deriveCampaignKey({ sourceRepo, baseCommit: commit })
  const canonicalCampaignDir = resolveDefaultCampaignDir({
    sourceRepo,
    baseCommit: commit,
    ...(envConfig.campaignStoreRoot !== undefined
      ? { campaignStoreRoot: envConfig.campaignStoreRoot }
      : {}),
  })
  const campaignDir =
    typeof opts['campaign-dir'] === 'string'
      ? resolve(opts['campaign-dir'])
      : canonicalCampaignDir

  if (
    campaignDir !== canonicalCampaignDir &&
    (existsSync(join(canonicalCampaignDir, 'campaign-ledger.json')) ||
      existsSync(join(canonicalCampaignDir, 'active.lock')))
  ) {
    io.stderr(
      `Error: Refusing --campaign-dir "${campaignDir}" because an authoritative campaign ledger or active lock already exists at "${canonicalCampaignDir}".\n`,
    )
    return 1
  }

  const durableLedger = new DurableCampaignLedger(campaignDir, {
    campaignKey,
    sourceRepo,
    baseCommit: commit,
  })
  let ledgerState = await durableLedger.initializeOrLoad({
    initialAuthorizedCumulativeMaxRequests:
      (priorAccounting?.historicalRequestsUsed ?? 0) + maxRequests,
    ...(maxEstimatedCostUsd !== undefined
      ? {
          initialAuthorizedCumulativeMaxCostUsd:
            (priorAccounting?.historicalEstimatedCostUsd ?? 0) + maxEstimatedCostUsd,
        }
      : {}),
    historicalBaselineRequestsUsed: priorAccounting?.historicalRequestsUsed ?? 0,
    historicalBaselineEstimatedCostUsd: priorAccounting?.historicalEstimatedCostUsd ?? 0,
    ...(priorAccounting?.historicalUncertainOutcomesCount !== undefined
      ? { historicalUncertainOutcomesCount: priorAccounting.historicalUncertainOutcomesCount }
      : {}),
  })

  if (authorizeAdditionalRequests !== undefined) {
    const costIncrement =
      maxEstimatedCostUsd !== undefined && ledgerState.authorizedCumulativeMaxCostUsd !== undefined
        ? Math.max(0, Number((maxEstimatedCostUsd - ledgerState.authorizedCumulativeMaxCostUsd).toFixed(6)))
        : maxEstimatedCostUsd

    ledgerState = await durableLedger.authorizeExtension({
      additionalRequests: authorizeAdditionalRequests,
      ...(costIncrement !== undefined && costIncrement > 0 ? { additionalCostUsd: costIncrement } : {}),
      reason: authorizationReason,
      runId,
    })
  }

  const priorReq = priorAccounting?.historicalRequestsUsed ?? 0
  const baselineAtRunStart = ledgerState.requestsUsed - priorReq
  const cumulativeAllowedFromLedger = ledgerState.authorizedCumulativeMaxRequests - priorReq
  const effectiveMaxRequests = Math.max(
    1,
    Math.min(baselineAtRunStart + maxRequests, cumulativeAllowedFromLedger),
  )

  const priorCost = priorAccounting?.historicalEstimatedCostUsd ?? 0
  const costBaselineAtRunStart = ledgerState.estimatedCostUsd - priorCost
  const effectiveMaxCost =
    ledgerState.authorizedCumulativeMaxCostUsd !== undefined
      ? Number(
          Math.max(
            0,
            Math.min(
              costBaselineAtRunStart + (maxEstimatedCostUsd ?? ledgerState.authorizedCumulativeMaxCostUsd),
              ledgerState.authorizedCumulativeMaxCostUsd - priorCost,
            ),
          ).toFixed(6),
        )
      : maxEstimatedCostUsd

  const budgetLimits = {
    maxRequests: effectiveMaxRequests,
    ...(effectiveMaxCost !== undefined ? { maxEstimatedCostUsd: effectiveMaxCost } : {}),
    ...(priorAccounting !== undefined ? { priorAccounting } : {}),
    durableCampaign: {
      ledger: durableLedger,
      runId,
    },
  }
  const budgetTracker = new ExecutionBudgetTracker(budgetLimits)
  budgetTracker.syncFromLedger(ledgerState)

  const geminiProvider = createProvider(envConfig, {
    apiKey: cred.apiKey,
    ...(typeof model === 'string' ? { defaultModel: model } : {}),
    budgetTracker,
  })

  const rawBackend = typeof opts['execution-backend'] === 'string' ? opts['execution-backend'] : 'direct'
  if (rawBackend !== 'direct' && rawBackend !== 'agent') {
    io.stderr(`Error: Unsupported --execution-backend "${rawBackend}". Use direct or agent.\n`)
    return 1
  }
  const executionBackend = rawBackend
  const agentId = typeof opts['agent'] === 'string' ? opts['agent'] : 'gemini-cli'
  let authorizeAgentSessions: number | undefined
  if (typeof opts['authorize-agent-sessions'] === 'string') {
    authorizeAgentSessions = parseInt(opts['authorize-agent-sessions'], 10)
    if (!Number.isInteger(authorizeAgentSessions) || authorizeAgentSessions < 1) {
      io.stderr('Error: --authorize-agent-sessions must be a positive integer\n')
      return 1
    }
  }
  let agentMaxTurns: number | undefined
  if (typeof opts['agent-max-turns'] === 'string') {
    agentMaxTurns = parseInt(opts['agent-max-turns'], 10)
    if (!Number.isInteger(agentMaxTurns) || agentMaxTurns < 1) {
      io.stderr('Error: --agent-max-turns must be a positive integer\n')
      return 1
    }
  }
  let agentTimeoutMs: number | undefined
  if (typeof opts['agent-timeout-ms'] === 'string') {
    agentTimeoutMs = parseInt(opts['agent-timeout-ms'], 10)
    if (!Number.isInteger(agentTimeoutMs) || agentTimeoutMs < 1000) {
      io.stderr('Error: --agent-timeout-ms must be >= 1000\n')
      return 1
    }
  }

  const agentRegistry = createAgentRegistry(envConfig)
  const { TaskFactory } = await import('@ownward/task-factory')
  const factory = new TaskFactory({
    provider: geminiProvider,
    agentRegistry,
    budgetTracker,
  })

  const result = await factory.run({
    repositoryPath: resolve(repo),
    baseCommit: commit,
    sourceRepo,
    ...(repoUrl !== undefined ? { repositoryUrl: repoUrl } : {}),
    runId,
    campaignDir,
    executionBackend,
    ...(executionBackend === 'agent' ? { agentId } : {}),
    ...(authorizeAgentSessions !== undefined ? { authorizeAgentSessions } : {}),
    ...(agentMaxTurns !== undefined ? { agentMaxTurns } : {}),
    ...(agentTimeoutMs !== undefined ? { agentTimeoutMs } : {}),
    resume: opts['resume'] === true,
    taskCount,
    outputDir: resolve(output),
    providerId,
    ...(typeof model === 'string' ? { model } : {}),
    ...(typeof opts['test-model'] === 'string' || typeof opts['impl-model'] === 'string'
      ? {
          roleModels: {
            ...(typeof opts['test-model'] === 'string'
              ? {
                  requirements_generation: opts['test-model'],
                  test_generation: opts['test-model'],
                }
              : {}),
            ...(typeof opts['impl-model'] === 'string'
              ? {
                  reference_implementation: opts['impl-model'],
                  repair: opts['impl-model'],
                }
              : {}),
          },
        }
      : {}),
    ...(typeof opts['fallback-model'] === 'string' && opts['fallback-model'].trim().length > 0
      ? {
          fallbackModels: opts['fallback-model']
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        }
      : {}),
    ...(opts['free-tier-only'] === true ? { freeTierOnly: true } : {}),
    mode: intelligenceMode,
    budget: budgetLimits,
    ...(maxRepairs !== undefined ? { maxRepairAttempts: maxRepairs } : {}),
    skipHarborValidation: opts['dry-run'] === true,
    ...(typeof opts['exclude-slugs'] === 'string' && opts['exclude-slugs'].trim().length > 0
      ? {
          excludedCandidateSlugs: opts['exclude-slugs']
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        }
      : {}),
    onProgress: (evt) => {
      io.stderr(`[${evt.stage}]${evt.taskSlug ? ` (${evt.taskSlug})` : ''} ${evt.message}\n`)
    },
  })

  io.stdout(JSON.stringify(result, null, 2) + '\n')
  return result.validatedCount >= taskCount || (opts['dry-run'] === true && result.status === 'completed') ? 0 : 1
}

async function loadPriorBudgetAccounting(filePath: string): Promise<PriorBudgetAccounting> {
  const raw = JSON.parse(await readFile(filePath, 'utf8')) as Record<string, unknown>
  if (typeof raw['historicalRequestsUsed'] === 'number' && typeof raw['historicalEstimatedCostUsd'] === 'number') {
    return raw as unknown as PriorBudgetAccounting
  }
  const budgetObj = raw['budget'] as Record<string, unknown> | undefined
  if (budgetObj && typeof budgetObj['requestsUsed'] === 'number') {
    return {
      historicalRequestsUsed:
        typeof budgetObj['cumulativeRequestsUsed'] === 'number'
          ? budgetObj['cumulativeRequestsUsed']
          : (budgetObj['requestsUsed'] as number),
      historicalEstimatedCostUsd:
        typeof budgetObj['cumulativeEstimatedCostUsd'] === 'number'
          ? budgetObj['cumulativeEstimatedCostUsd']
          : typeof budgetObj['estimatedCostUsd'] === 'number'
            ? (budgetObj['estimatedCostUsd'] as number)
            : 0,
      ...(typeof budgetObj['totalTokens'] === 'number'
        ? { historicalTotalTokens: budgetObj['totalTokens'] }
        : {}),
      ...(typeof budgetObj['uncertainOutcomesCount'] === 'number'
        ? { historicalUncertainOutcomesCount: budgetObj['uncertainOutcomesCount'] }
        : {}),
    }
  }
  throw new Error(`Invalid prior budget ledger JSON at ${filePath}`)
}

function createAgentRegistry(envConfig: CliEnvironment): CodingAgentRegistry {
  if (envConfig.agentRegistry) {
    return envConfig.agentRegistry
  }
  const reg = new CodingAgentRegistry()
  reg.register(new GeminiCliAdapter())
  reg.register(new AgyCliAdapter())
  return reg
}

async function runAgentsCommand(
  subPositionals: string[],
  opts: Record<string, string | boolean | string[] | undefined>,
  io: CliIo,
  envConfig: CliEnvironment,
): Promise<number> {
  const sub = subPositionals[0]
  const registry = createAgentRegistry(envConfig)
  const envArg = envConfig.env ? { env: envConfig.env } : {}

  switch (sub) {
    case 'list': {
      const agents = await registry.discoverAll(envArg)
      io.stdout(JSON.stringify({ agents }, null, 2) + '\n')
      return 0
    }
    case 'check': {
      const agentId = typeof opts['agent'] === 'string' ? opts['agent'] : 'gemini-cli'
      const adapter = registry.get(agentId)
      if (!adapter) {
        io.stderr(`Unknown coding agent "${agentId}".\n`)
        return 1
      }
      const info = await adapter.discover(envArg)
      io.stdout(JSON.stringify(info, null, 2) + '\n')
      return info.authReady && info.freeTierSafeguardPassed ? 0 : 1
    }
    case 'run': {
      const agentId = typeof opts['agent'] === 'string' ? opts['agent'] : 'gemini-cli'
      const adapter = registry.get(agentId)
      if (!adapter) {
        io.stderr(`Unknown coding agent "${agentId}".\n`)
        return 1
      }
      const repo = opts['repo']
      const commit = opts['commit']
      const prompt = opts['prompt']
      const role = (typeof opts['role'] === 'string' ? opts['role'] : 'diagnostic_readonly') as AgentRole
      if (typeof repo !== 'string' || typeof commit !== 'string' || typeof prompt !== 'string') {
        io.stderr('Usage: ownward agents run --agent gemini-cli --repo <dir> --commit <sha> --role <role> --prompt <text>\n')
        return 1
      }
      if (role !== 'test_authoring' && role !== 'reference_implementation' && role !== 'diagnostic_readonly') {
        io.stderr(`Invalid --role "${role}". Expected test_authoring, reference_implementation, or diagnostic_readonly.\n`)
        return 1
      }

      const sourceRepo =
        typeof opts['source-repo'] === 'string'
          ? opts['source-repo']
          : extractRepoId(typeof opts['repo-url'] === 'string' ? opts['repo-url'] : undefined, resolve(repo))
      const runId = typeof opts['run-id'] === 'string' ? opts['run-id'] : `agent-${Date.now()}`
      const campaignKey = deriveCampaignKey({ sourceRepo, baseCommit: commit })
      const canonicalCampaignDir = resolveDefaultCampaignDir({
        sourceRepo,
        baseCommit: commit,
        ...(envConfig.campaignStoreRoot !== undefined ? { campaignStoreRoot: envConfig.campaignStoreRoot } : {}),
      })
      const campaignDir = typeof opts['campaign-dir'] === 'string' ? resolve(opts['campaign-dir']) : canonicalCampaignDir
      if (
        campaignDir !== canonicalCampaignDir &&
        (existsSync(join(canonicalCampaignDir, 'campaign-ledger.json')) ||
          existsSync(join(canonicalCampaignDir, 'active.lock')))
      ) {
        io.stderr(
          `Error: Refusing --campaign-dir "${campaignDir}" because canonical campaign exists at "${canonicalCampaignDir}".\n`,
        )
        return 1
      }

      let authorizeSessions: number | undefined
      if (typeof opts['authorize-agent-sessions'] === 'string') {
        authorizeSessions = parseInt(opts['authorize-agent-sessions'], 10)
        if (!Number.isInteger(authorizeSessions) || authorizeSessions < 1) {
          io.stderr('Error: --authorize-agent-sessions must be a positive integer\n')
          return 1
        }
      }
      const maxTurns = typeof opts['agent-max-turns'] === 'string' ? parseInt(opts['agent-max-turns'], 10) : 12
      const timeoutMs = typeof opts['agent-timeout-ms'] === 'string' ? parseInt(opts['agent-timeout-ms'], 10) : 240_000
      const reason = typeof opts['authorization-reason'] === 'string' ? opts['authorization-reason'] : 'CLI agent session authorization'

      const { acquireCampaignLock, DurableCampaignLedger } = await import('@ownward/core/node')
      const lock = await acquireCampaignLock({ campaignDir, campaignKey, runId })
      try {
        const ledger = new DurableCampaignLedger(campaignDir, { campaignKey, sourceRepo, baseCommit: commit })
        await ledger.initializeOrLoad({
          initialAuthorizedCumulativeMaxRequests: 0,
          historicalBaselineRequestsUsed: 0,
          historicalBaselineEstimatedCostUsd: 0,
        })
        if (authorizeSessions !== undefined) {
          await ledger.authorizeAgentExtension({
            additionalSessions: authorizeSessions,
            maxTurnsPerSession: maxTurns,
            reason,
            runId,
          })
        }
        const disc = await adapter.discover(envArg)
        const { sessionReservationId } = await ledger.reserveAgentSession({
          agentId: adapter.id,
          ...(disc.version !== undefined ? { agentVersion: disc.version } : {}),
          role,
          runId,
          maxTurns,
          ...(typeof opts['model'] === 'string' ? { model: opts['model'] } : {}),
        })

        const ws = await createIsolatedAgentWorkspace({
          mode: 'git-worktree-process',
          baselineRepoPath: resolve(repo),
          baseCommit: commit,
          scope: { role, readOnly: role === 'diagnostic_readonly' },
          allowNetwork: true,
          maxSessionTurns: maxTurns,
        })
        let result: Awaited<ReturnType<typeof adapter.execute>> | undefined
        try {
          result = await adapter.execute({
            role,
            prompt,
            workingDir: ws.workspaceDir,
            ...(typeof opts['model'] === 'string' ? { model: opts['model'] } : {}),
            maxTurns,
            timeoutMs,
            readOnly: role === 'diagnostic_readonly',
            approvalMode: role === 'diagnostic_readonly' ? 'plan' : 'auto_edit',
          })
          const captured =
            role === 'diagnostic_readonly' || result.status !== 'succeeded'
              ? undefined
              : await captureAndVerifyWorkspaceChanges(ws)
          io.stdout(
            JSON.stringify(
              {
                sessionReservationId,
                agentResult: result,
                ...(captured !== undefined ? { capturedChanges: captured } : {}),
              },
              null,
              2,
            ) + '\n',
          )
          return result.status === 'succeeded' && (captured === undefined || captured.valid) ? 0 : 1
        } finally {
          await ws.cleanup()
          await ledger.reconcileAgentSession({
            sessionReservationId,
            outcome:
              result?.status === 'succeeded'
                ? 'completed'
                : result?.status === 'timeout'
                  ? 'timeout'
                  : result?.status === 'cancelled'
                    ? 'cancelled'
                    : result?.status === 'turn_limit_exceeded'
                      ? 'turn_limit_exceeded'
                      : 'failed',
            ...(result?.sessionId !== undefined ? { agentSessionId: result.sessionId } : {}),
            ...(result !== undefined ? { durationMs: result.durationMs } : {}),
            ...(result?.usage.reportedModelRequests !== undefined
              ? { reportedModelRequests: result.usage.reportedModelRequests }
              : {}),
            ...(result?.usage.totalTokens !== undefined
              ? { reportedTotalTokens: result.usage.totalTokens }
              : {}),
            ...(result !== undefined ? { reportedModels: result.reportedModels } : {}),
            pricingStatus: result?.usage.pricingStatus ?? 'unknown',
          })
        }
      } finally {
        await lock.release()
      }
    }
    default:
      io.stderr(`Unknown agents subcommand: ${sub ?? '(missing)'}\n`)
      printHelp(io)
      return 1
  }
}

function extractRepoId(repoUrl: string | undefined, repoPath: string): string {
  if (repoUrl) {
    const match = repoUrl.replace(/\.git$/i, '').match(/github\.com[:/]([^/]+\/[^/]+)$/i)
    if (match?.[1]) return match[1]
  }
  const parts = repoPath.replace(/\\/g, '/').split('/')
  return `${parts.at(-2) ?? 'unknown'}/${parts.at(-1) ?? 'unknown'}`
}

function printHelp(io: CliIo): void {
  io.stdout(`
Ownward CLI — Voice-first AI technical partner

COMMANDS
  harbor doctor                 Check Harbor CLI & Docker environment
  harbor lint <taskDir>         Lint a Harbor task package
  harbor run <taskDir>          Run nop, oracle, or both validations
  harbor validate <taskDir>     Run lint + nop + oracle and emit JSON report
  provider status               Inspect credential status and privacy notice (no API call)
  provider smoke-test           Run minimal structured-output check (uses API credits)
  models list                   List and inspect account-accessible Gemini models
  agents list                   Discover registered coding agents and capabilities
  agents check                  Verify coding-agent version, auth, and $0 safeguard
  agents run                    Run one authorized coding-agent session in isolation
  task-factory                  Run the automated Coding Task Factory pipeline

OPTIONS
  --provider <gemini>           Intelligence provider (default: gemini)
  --model <modelId>             Model identifier override (default: gemini-4-hydrogen)
  --fallback-model <id,...>     Bounded fallback model(s) on transient overload/timeout
  --free-tier-only              Enforce Free Tier eligibility on fallback models
  --mode <quick|balanced|thorough> Intelligence mode (or nop|oracle|both for harbor run)
  --count <n>                   Target number of validated tasks (default: 5)
  --max-requests <n>            Max outbound model requests (default: ${DEFAULT_BALANCED_MAX_REQUESTS} * count)
  --max-cost <usd>              Optional cumulative dollar ceiling
  --max-repairs <n>             Max bounded repairs per candidate task
  --run-id <id>                 Stable run identifier for checkpoints/evidence
  --campaign-dir <path>         Override shared cross-process campaign lock/ledger directory
  --authorize-additional-requests <n> Explicitly extend cumulative campaign request ceiling
  --authorization-reason <text> Audit reason recorded with an explicit allowance extension
  --resume                      Resume validated checkpoints for --run-id
  --prior-ledger <path>         Reconciled prior run ledger JSON for cumulative accounting
  --execution-backend <direct|agent> TaskFactory test/impl backend (default: direct)
  --agent <id>                  Coding agent adapter for --execution-backend agent
  --authorize-agent-sessions <n> Explicitly authorize coding-agent sessions in ledger
  --agent-max-turns <n>         Max session turns per coding-agent invocation
  --agent-timeout-ms <ms>       Timeout per coding-agent invocation in ms
  --load-dotenv                 Explicitly read .local/.env if env vars are unset
  --refresh                     Force refresh cached model discovery
  --dry-run                     Write Harbor packages without running Docker validation
`)
}
