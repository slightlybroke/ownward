import type { DurableCampaignLedgerHandle } from './campaignTypes'
import {
  NormalizedProviderError,
  type UsageTelemetry,
  type WorkloadRole,
} from './types'

export interface PriorBudgetAccounting {
  readonly historicalRequestsUsed: number
  readonly historicalEstimatedCostUsd: number
  readonly historicalTotalTokens?: number
  readonly historicalUncertainOutcomesCount?: number
  readonly allowanceExtensionNote?: string
  readonly historicalRunSummaries?: ReadonlyArray<{
    readonly runId: string
    readonly requestsUsed: number
    readonly estimatedCostUsd: number
    readonly outcome: string
  }>
}

export interface ExecutionBudgetLimits {
  readonly maxRequests: number
  readonly maxEstimatedCostUsd?: number
  readonly maxTotalTokens?: number
  /** Fallback dollar allowance reserved when a timed-out/cancelled call has unknown billing. */
  readonly uncertainAttemptReserveUsd?: number
  /** Prior reconciled historical accounting (does not reduce the new explicit extension allowance). */
  readonly priorAccounting?: PriorBudgetAccounting
  /** Optional cross-process durable campaign ledger backing pre-dispatch reservations. */
  readonly durableCampaign?: {
    readonly ledger: DurableCampaignLedgerHandle
    readonly runId: string
  }
}

export interface BudgetLedgerEntry {
  readonly timestamp: string
  readonly role?: WorkloadRole
  readonly model: string
  readonly outcome: 'succeeded' | 'failed' | 'timeout' | 'aborted'
  readonly usage?: UsageTelemetry
  readonly billedRequests: number
  readonly costUsd: number
  readonly uncertain: boolean
}

export interface ExecutionBudgetSnapshot {
  readonly requestsUsed: number
  readonly maxRequests: number
  readonly promptTokens: number
  readonly cachedInputTokens: number
  readonly completionTokens: number
  readonly thinkingTokens: number
  readonly totalTokens: number
  readonly estimatedCostUsd: number
  readonly maxEstimatedCostUsd?: number
  readonly uncertainOutcomesCount: number
  readonly hasUnknownPricing: boolean
  readonly historicalRequestsUsed: number
  readonly historicalEstimatedCostUsd: number
  readonly cumulativeRequestsUsed: number
  readonly cumulativeEstimatedCostUsd: number
  readonly allowanceExtensionNote?: string
  readonly historicalRunSummaries?: PriorBudgetAccounting['historicalRunSummaries']
  readonly entries: readonly BudgetLedgerEntry[]
}

/**
 * Tracks requests, tokens, retries, rejected candidates, and conservative cost estimates
 * across all stages of a task or multi-task generation campaign, while preserving
 * cumulative historical accounting across resumed or extended runs.
 */
export class ExecutionBudgetTracker {
  private requestsUsed = 0
  private promptTokens = 0
  private cachedInputTokens = 0
  private completionTokens = 0
  private thinkingTokens = 0
  private totalTokens = 0
  private estimatedCostUsd = 0
  private uncertainOutcomesCount = 0
  private hasUnknownPricing = false
  private readonly entries: BudgetLedgerEntry[] = []

  constructor(
    private readonly limits: ExecutionBudgetLimits,
    initialCurrentState?: {
      readonly requestsUsed?: number
      readonly promptTokens?: number
      readonly cachedInputTokens?: number
      readonly completionTokens?: number
      readonly thinkingTokens?: number
      readonly totalTokens?: number
      readonly estimatedCostUsd?: number
      readonly uncertainOutcomesCount?: number
      readonly hasUnknownPricing?: boolean
      readonly entries?: readonly BudgetLedgerEntry[]
    },
  ) {
    if (limits.maxRequests < 1) {
      throw new Error(`Budget maxRequests must be >= 1 (received ${limits.maxRequests})`)
    }
    if (initialCurrentState) {
      this.requestsUsed = initialCurrentState.requestsUsed ?? 0
      this.promptTokens = initialCurrentState.promptTokens ?? 0
      this.cachedInputTokens = initialCurrentState.cachedInputTokens ?? 0
      this.completionTokens = initialCurrentState.completionTokens ?? 0
      this.thinkingTokens = initialCurrentState.thinkingTokens ?? 0
      this.totalTokens = initialCurrentState.totalTokens ?? 0
      this.estimatedCostUsd = initialCurrentState.estimatedCostUsd ?? 0
      this.uncertainOutcomesCount = initialCurrentState.uncertainOutcomesCount ?? 0
      this.hasUnknownPricing = initialCurrentState.hasUnknownPricing ?? false
      if (initialCurrentState.entries) {
        this.entries.push(...initialCurrentState.entries)
      }
    }
  }

  /**
   * Reserves capacity for one outbound network attempt (including retries).
   * Throws `budget_exceeded` before sending a request that would exceed limits
   * or whose worst-case estimated cost would breach the configured ceiling.
   */
  assertCanAttempt(
    providerId: string,
    reserveEstimate?: {
      readonly estimatedWorstCaseCostUsd?: number
      readonly estimatedWorstCaseTokens?: number
    },
  ): void {
    if (this.requestsUsed >= this.limits.maxRequests) {
      throw new NormalizedProviderError({
        code: 'budget_exceeded',
        providerId,
        retryable: false,
        message: `Execution budget exhausted: ${this.requestsUsed}/${this.limits.maxRequests} requests used.`,
      })
    }

    const worstCaseCost = reserveEstimate?.estimatedWorstCaseCostUsd ?? 0
    if (
      this.limits.maxEstimatedCostUsd !== undefined &&
      (this.estimatedCostUsd >= this.limits.maxEstimatedCostUsd ||
        this.estimatedCostUsd + worstCaseCost > this.limits.maxEstimatedCostUsd)
    ) {
      throw new NormalizedProviderError({
        code: 'budget_exceeded',
        providerId,
        retryable: false,
        message: `Cost ceiling reached or insufficient reserve ($${this.estimatedCostUsd.toFixed(4)} used + $${worstCaseCost.toFixed(4)} worst-case reserve > $${this.limits.maxEstimatedCostUsd.toFixed(2)}).`,
      })
    }

    const worstCaseTokens = reserveEstimate?.estimatedWorstCaseTokens ?? 0
    if (
      this.limits.maxTotalTokens !== undefined &&
      (this.totalTokens >= this.limits.maxTotalTokens ||
        this.totalTokens + worstCaseTokens > this.limits.maxTotalTokens)
    ) {
      throw new NormalizedProviderError({
        code: 'budget_exceeded',
        providerId,
        retryable: false,
        message: `Token budget reached or insufficient reserve (${this.totalTokens} + ${worstCaseTokens} > ${this.limits.maxTotalTokens}).`,
      })
    }
  }

  /**
   * Cross-process-safe async reservation before outbound network dispatch.
   * When backed by a `DurableCampaignLedger`, reserves capacity atomically under an OS mutex
   * before any request leaves the process; falls back to `assertCanAttempt` otherwise.
   */
  async reserveAttempt(
    providerId: string,
    reserveEstimate?: {
      readonly estimatedWorstCaseCostUsd?: number
      readonly estimatedWorstCaseTokens?: number
    },
    meta?: {
      readonly model: string
      readonly role?: WorkloadRole
    },
  ): Promise<string | undefined> {
    if (this.limits.durableCampaign) {
      const { reservationId, state } = await this.limits.durableCampaign.ledger.reserveAttempt({
        providerId,
        runId: this.limits.durableCampaign.runId,
        model: meta?.model ?? 'unknown',
        ...(meta?.role !== undefined ? { role: meta.role } : {}),
        ...(reserveEstimate?.estimatedWorstCaseCostUsd !== undefined
          ? { worstCaseCostUsd: reserveEstimate.estimatedWorstCaseCostUsd }
          : {}),
        uncertainReserveUsd: this.limits.uncertainAttemptReserveUsd ?? 0.05,
      })
      this.requestsUsed = Math.max(
        0,
        state.requestsUsed - (this.limits.priorAccounting?.historicalRequestsUsed ?? 0),
      )
      this.estimatedCostUsd = Math.max(
        0,
        state.estimatedCostUsd - (this.limits.priorAccounting?.historicalEstimatedCostUsd ?? 0),
      )
      this.uncertainOutcomesCount = state.uncertainOutcomesCount
      return reservationId
    }

    this.assertCanAttempt(providerId, reserveEstimate)
    return undefined
  }

  /**
   * Synchronizes in-memory counters from the authoritative cross-process campaign ledger.
   */
  syncFromLedger(state: {
    readonly requestsUsed: number
    readonly estimatedCostUsd: number
    readonly uncertainOutcomesCount: number
    readonly authorizedCumulativeMaxRequests: number
  }): void {
    const priorReq = this.limits.priorAccounting?.historicalRequestsUsed ?? 0
    const priorCost = this.limits.priorAccounting?.historicalEstimatedCostUsd ?? 0
    this.requestsUsed = Math.max(0, state.requestsUsed - priorReq)
    this.estimatedCostUsd = Math.max(0, state.estimatedCostUsd - priorCost)
    this.uncertainOutcomesCount = state.uncertainOutcomesCount
  }

  /**
   * Reconciles a completed, failed, or interrupted reservation with actual provider telemetry.
   */
  async reconcileAttempt(
    reservationId: string | undefined,
    params: {
      readonly model: string
      readonly role?: WorkloadRole
      readonly outcome: 'succeeded' | 'failed' | 'timeout' | 'aborted'
      readonly usage?: UsageTelemetry
      readonly errorCode?: string
      readonly httpStatus?: number
      readonly errorMessage?: string
    },
  ): Promise<ExecutionBudgetSnapshot> {
    if (this.limits.durableCampaign && reservationId) {
      const state = await this.limits.durableCampaign.ledger.reconcileAttempt({
        reservationId,
        outcome: params.outcome,
        ...(params.usage !== undefined ? { usage: params.usage } : {}),
        ...(params.errorCode !== undefined ? { errorCode: params.errorCode } : {}),
        ...(params.httpStatus !== undefined ? { httpStatus: params.httpStatus } : {}),
        ...(params.errorMessage !== undefined ? { errorMessage: params.errorMessage } : {}),
      })
      const snap = this.recordAttempt(params)
      // Keep durable ledger request & cost totals authoritative across processes
      this.requestsUsed = Math.max(
        0,
        state.requestsUsed - (this.limits.priorAccounting?.historicalRequestsUsed ?? 0),
      )
      this.estimatedCostUsd = Math.max(
        0,
        state.estimatedCostUsd - (this.limits.priorAccounting?.historicalEstimatedCostUsd ?? 0),
      )
      this.uncertainOutcomesCount = state.uncertainOutcomesCount
      return {
        ...snap,
        requestsUsed: this.requestsUsed,
        estimatedCostUsd: Number(this.estimatedCostUsd.toFixed(6)),
        uncertainOutcomesCount: this.uncertainOutcomesCount,
        cumulativeRequestsUsed: state.requestsUsed,
        cumulativeEstimatedCostUsd: Number(state.estimatedCostUsd.toFixed(6)),
      }
    }

    return this.recordAttempt(params)
  }

  /**
   * Records a completed request attempt (or retry attempt) and returns updated totals.
   */
  recordAttempt(params: {
    readonly model: string
    readonly role?: WorkloadRole
    readonly outcome: 'succeeded' | 'failed' | 'timeout' | 'aborted'
    readonly usage?: UsageTelemetry
  }): ExecutionBudgetSnapshot {
    this.requestsUsed += 1

    const usage = params.usage
    let costUsd = usage?.estimatedCostUsd ?? 0
    const uncertain =
      params.outcome === 'timeout' ||
      params.outcome === 'aborted' ||
      usage?.isConservativeEstimate === true

    if (usage) {
      this.promptTokens += usage.promptTokens
      this.cachedInputTokens += usage.cachedInputTokens ?? 0
      this.completionTokens += usage.completionTokens
      this.thinkingTokens += usage.thinkingTokens ?? 0
      this.totalTokens += usage.totalTokens
      if (usage.pricingStatus === 'unknown') {
        this.hasUnknownPricing = true
      }
    } else if (uncertain) {
      const reserve = this.limits.uncertainAttemptReserveUsd ?? 0.05
      costUsd = reserve
      this.uncertainOutcomesCount += 1
    }

    if (uncertain && usage) {
      this.uncertainOutcomesCount += 1
    }

    this.estimatedCostUsd += costUsd

    const entry: BudgetLedgerEntry = {
      timestamp: new Date().toISOString(),
      model: params.model,
      outcome: params.outcome,
      billedRequests: 1,
      costUsd,
      uncertain,
      ...(params.role !== undefined ? { role: params.role } : {}),
      ...(usage !== undefined ? { usage } : {}),
    }
    this.entries.push(entry)

    return this.snapshot()
  }

  snapshot(): ExecutionBudgetSnapshot {
    const prior = this.limits.priorAccounting
    const historicalRequestsUsed = prior?.historicalRequestsUsed ?? 0
    const historicalEstimatedCostUsd = prior?.historicalEstimatedCostUsd ?? 0

    return {
      requestsUsed: this.requestsUsed,
      maxRequests: this.limits.maxRequests,
      promptTokens: this.promptTokens,
      cachedInputTokens: this.cachedInputTokens,
      completionTokens: this.completionTokens,
      thinkingTokens: this.thinkingTokens,
      totalTokens: this.totalTokens,
      estimatedCostUsd: Number(this.estimatedCostUsd.toFixed(6)),
      uncertainOutcomesCount: this.uncertainOutcomesCount,
      hasUnknownPricing: this.hasUnknownPricing,
      historicalRequestsUsed,
      historicalEstimatedCostUsd: Number(historicalEstimatedCostUsd.toFixed(6)),
      cumulativeRequestsUsed: historicalRequestsUsed + this.requestsUsed,
      cumulativeEstimatedCostUsd: Number(
        (historicalEstimatedCostUsd + this.estimatedCostUsd).toFixed(6),
      ),
      ...(prior?.allowanceExtensionNote !== undefined
        ? { allowanceExtensionNote: prior.allowanceExtensionNote }
        : {}),
      ...(prior?.historicalRunSummaries !== undefined
        ? { historicalRunSummaries: prior.historicalRunSummaries }
        : {}),
      entries: [...this.entries],
      ...(this.limits.maxEstimatedCostUsd !== undefined
        ? { maxEstimatedCostUsd: this.limits.maxEstimatedCostUsd }
        : {}),
    }
  }
}
