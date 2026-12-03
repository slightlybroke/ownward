import type { UsageTelemetry, WorkloadRole } from './types'

export type CampaignReservationState =
  | 'reserved'
  | 'completed'
  | 'failed'
  | 'uncertain_interrupted'

export interface CampaignReservationRecord {
  readonly reservationId: string
  readonly pid: number
  readonly runId: string
  readonly model: string
  readonly role?: WorkloadRole
  readonly state: CampaignReservationState
  readonly worstCaseCostUsd: number
  readonly uncertainReserveUsd: number
  readonly actualCostUsd?: number
  readonly usage?: UsageTelemetry
  readonly errorCode?: string
  readonly httpStatus?: number
  readonly errorMessage?: string
  readonly createdAt: string
  readonly updatedAt: string
}

export type CampaignAgentSessionState =
  | 'running'
  | 'completed'
  | 'failed'
  | 'timeout'
  | 'cancelled'
  | 'turn_limit_exceeded'
  | 'uncertain_interrupted'

export interface CampaignAgentSessionRecord {
  readonly sessionReservationId: string
  readonly agentId: string
  readonly agentVersion?: string
  readonly agentSessionId?: string
  readonly role: string
  readonly pid: number
  readonly runId: string
  readonly model?: string
  readonly maxTurns?: number
  readonly state: CampaignAgentSessionState
  readonly durationMs?: number
  readonly reportedModelRequests?: number
  readonly reportedTotalTokens?: number
  readonly reportedModels?: readonly string[]
  readonly pricingStatus: 'known' | 'unknown' | 'not_reported'
  readonly estimatedCostUsd?: number
  readonly createdAt: string
  readonly updatedAt: string
}

export interface CampaignAgentAllowanceExtension {
  readonly timestamp: string
  readonly additionalSessions: number
  readonly maxTurnsPerSession?: number
  readonly reason: string
  readonly runId?: string
}

export interface CampaignAllowanceExtension {
  readonly timestamp: string
  readonly additionalRequests: number
  readonly additionalCostUsd?: number
  readonly reason: string
  readonly runId?: string
}

export interface CampaignLedgerState {
  readonly schemaVersion: '1.0'
  readonly campaignKey: string
  readonly sourceRepo: string
  readonly baseCommit: string
  readonly authorizedCumulativeMaxRequests: number
  readonly authorizedCumulativeMaxCostUsd?: number
  readonly historicalBaselineRequestsUsed: number
  readonly historicalBaselineEstimatedCostUsd: number
  readonly requestsUsed: number
  readonly estimatedCostUsd: number
  readonly uncertainOutcomesCount: number
  readonly allowanceExtensions: readonly CampaignAllowanceExtension[]
  readonly reservations: readonly CampaignReservationRecord[]
  readonly authorizedMaxAgentSessions?: number
  readonly agentSessionsUsed?: number
  readonly agentAllowanceExtensions?: readonly CampaignAgentAllowanceExtension[]
  readonly agentSessions?: readonly CampaignAgentSessionRecord[]
  readonly updatedAt: string
}

export interface CampaignLockRecord {
  readonly pid: number
  readonly token: string
  readonly campaignKey: string
  readonly runId: string
  readonly host: string
  readonly startedAt: string
  readonly heartbeatAt: string
}

export interface CampaignLockHandle {
  readonly lockPath: string
  readonly token: string
  readonly campaignKey: string
  release(): Promise<void>
}

export interface DurableCampaignLedgerHandle {
  readonly ledgerPath: string
  initializeOrLoad(defaults?: {
    readonly initialAuthorizedCumulativeMaxRequests?: number
    readonly initialAuthorizedCumulativeMaxCostUsd?: number
    readonly historicalBaselineRequestsUsed?: number
    readonly historicalBaselineEstimatedCostUsd?: number
    readonly historicalUncertainOutcomesCount?: number
  }): Promise<CampaignLedgerState>
  authorizeExtension(params: {
    readonly additionalRequests: number
    readonly additionalCostUsd?: number
    readonly reason: string
    readonly runId?: string
  }): Promise<CampaignLedgerState>
  reserveAttempt(params: {
    readonly providerId: string
    readonly runId: string
    readonly model: string
    readonly role?: WorkloadRole
    readonly worstCaseCostUsd?: number
    readonly uncertainReserveUsd?: number
  }): Promise<{ readonly reservationId: string; readonly state: CampaignLedgerState }>
  reconcileAttempt(params: {
    readonly reservationId: string
    readonly outcome: 'succeeded' | 'failed' | 'timeout' | 'aborted'
    readonly usage?: UsageTelemetry
    readonly errorCode?: string
    readonly httpStatus?: number
    readonly errorMessage?: string
  }): Promise<CampaignLedgerState>
  authorizeAgentExtension(params: {
    readonly additionalSessions: number
    readonly maxTurnsPerSession?: number
    readonly reason: string
    readonly runId?: string
  }): Promise<CampaignLedgerState>
  reserveAgentSession(params: {
    readonly agentId: string
    readonly agentVersion?: string
    readonly role: string
    readonly runId: string
    readonly model?: string
    readonly maxTurns?: number
  }): Promise<{ readonly sessionReservationId: string; readonly state: CampaignLedgerState }>
  reconcileAgentSession(params: {
    readonly sessionReservationId: string
    readonly outcome: 'completed' | 'failed' | 'timeout' | 'cancelled' | 'turn_limit_exceeded'
    readonly agentSessionId?: string
    readonly durationMs?: number
    readonly reportedModelRequests?: number
    readonly reportedTotalTokens?: number
    readonly reportedModels?: readonly string[]
    readonly pricingStatus: 'known' | 'unknown' | 'not_reported'
    readonly estimatedCostUsd?: number
  }): Promise<CampaignLedgerState>
}
