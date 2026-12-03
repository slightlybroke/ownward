import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join, resolve } from 'node:path'
import {
  NormalizedProviderError,
  type UsageTelemetry,
  type WorkloadRole,
} from './types'
import type {
  CampaignAgentAllowanceExtension,
  CampaignAgentSessionRecord,
  CampaignAgentSessionState,
  CampaignAllowanceExtension,
  CampaignLedgerState,
  CampaignLockHandle,
  CampaignLockRecord,
  CampaignReservationRecord,
  CampaignReservationState,
  DurableCampaignLedgerHandle,
} from './campaignTypes'

export type {
  CampaignAgentAllowanceExtension,
  CampaignAgentSessionRecord,
  CampaignAgentSessionState,
  CampaignAllowanceExtension,
  CampaignLedgerState,
  CampaignLockHandle,
  CampaignLockRecord,
  CampaignReservationRecord,
  CampaignReservationState,
  DurableCampaignLedgerHandle,
} from './campaignTypes'

export function deriveCampaignKey(params: {
  readonly sourceRepo: string
  readonly baseCommit: string
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        sourceRepo: params.sourceRepo.trim().toLowerCase(),
        baseCommit: params.baseCommit.trim().toLowerCase(),
      }),
      'utf8',
    )
    .digest('hex')
    .slice(0, 24)
}

export function resolveDefaultCampaignDir(params: {
  readonly sourceRepo: string
  readonly baseCommit: string
  readonly campaignStoreRoot?: string
}): string {
  const key = deriveCampaignKey(params)
  const root = params.campaignStoreRoot ?? resolve(process.cwd(), '.local', 'campaigns')
  return join(root, key)
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    return code === 'EPERM'
  }
}

async function writeAtomicJson(filePath: string, payload: unknown): Promise<void> {
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`
  await writeFile(tmpPath, JSON.stringify(payload, null, 2) + '\n', 'utf8')
  await rename(tmpPath, filePath)
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

/**
 * Acquires an OS-atomic exclusive lock (`O_CREAT | O_EXCL`) preventing concurrent
 * execution or resume of the same campaign across separate processes.
 */
export async function acquireCampaignLock(params: {
  readonly campaignDir: string
  readonly campaignKey: string
  readonly runId: string
  readonly staleLockMs?: number
}): Promise<CampaignLockHandle> {
  const staleLockMs = params.staleLockMs ?? 120_000
  await mkdir(params.campaignDir, { recursive: true })
  const lockPath = join(params.campaignDir, 'active.lock')
  const token = randomBytes(12).toString('hex')

  const makeRecord = (): CampaignLockRecord => {
    const now = new Date().toISOString()
    return {
      pid: process.pid,
      token,
      campaignKey: params.campaignKey,
      runId: params.runId,
      host: hostname(),
      startedAt: now,
      heartbeatAt: now,
    }
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(lockPath, 'wx')
      try {
        await handle.writeFile(JSON.stringify(makeRecord(), null, 2) + '\n', 'utf8')
      } finally {
        await handle.close()
      }

      const heartbeatIntervalMs = Math.max(1_000, Math.min(10_000, Math.floor(staleLockMs / 3)))
      const timer = setInterval(() => {
        void (async () => {
          try {
            if (!existsSync(lockPath)) return
            const current = JSON.parse(await readFile(lockPath, 'utf8')) as Partial<CampaignLockRecord>
            if (current.token !== token) return
            await writeAtomicJson(lockPath, {
              ...current,
              heartbeatAt: new Date().toISOString(),
            })
          } catch {
            // ignore transient heartbeat write error
          }
        })()
      }, heartbeatIntervalMs)
      timer.unref()

      return {
        lockPath,
        token,
        campaignKey: params.campaignKey,
        async release(): Promise<void> {
          clearInterval(timer)
          try {
            const current = JSON.parse(await readFile(lockPath, 'utf8')) as Partial<CampaignLockRecord>
            if (current.token === token) {
              await unlink(lockPath)
            }
          } catch {
            // already removed or inaccessible
          }
        },
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code
      if (code !== 'EEXIST') throw err

      let existing: Partial<CampaignLockRecord> | undefined
      try {
        existing = JSON.parse(await readFile(lockPath, 'utf8')) as Partial<CampaignLockRecord>
      } catch {
        // Possibly half-written by concurrent creator; pause briefly and re-read
        await sleepMs(35)
        try {
          existing = JSON.parse(await readFile(lockPath, 'utf8')) as Partial<CampaignLockRecord>
        } catch {
          existing = undefined
        }
      }

      const existingPid = existing?.pid ?? -1
      const alive = isProcessAlive(existingPid)
      const hbMs = existing?.heartbeatAt ? Date.parse(existing.heartbeatAt) : NaN
      const fresh = Number.isFinite(hbMs) && Date.now() - hbMs < staleLockMs

      // Never steal ownership from a process whose PID is still alive, even with a stale heartbeat
      if (alive) {
        throw new NormalizedProviderError({
          code: 'invalid_request',
          providerId: 'ownward',
          retryable: false,
          message: `Campaign "${params.campaignKey}" is already locked by an active process (pid=${existingPid}, runId=${existing?.runId ?? 'unknown'}). Resuming an active campaign is rejected.`,
        })
      }

      // Dead-PID or orphaned stale lock: verify unchanged token before unlinking so reclaimers do not race
      if (attempt === 0 && (!existing?.pid || !alive || !fresh)) {
        try {
          if (existing?.token) {
            const recheck = JSON.parse(await readFile(lockPath, 'utf8')) as Partial<CampaignLockRecord>
            if (recheck.token === existing.token && recheck.pid === existing.pid) {
              await unlink(lockPath).catch(() => undefined)
            }
          } else {
            await unlink(lockPath).catch(() => undefined)
          }
        } catch {
          // ignore
        }
        continue
      }

      throw new NormalizedProviderError({
        code: 'invalid_request',
        providerId: 'ownward',
        retryable: false,
        message: `Campaign "${params.campaignKey}" lock is held concurrently by another process.`,
      })
    }
  }

  throw new NormalizedProviderError({
    code: 'invalid_request',
    providerId: 'ownward',
    retryable: false,
    message: `Unable to acquire lock for campaign "${params.campaignKey}".`,
  })
}

/**
 * Cross-process durable campaign budget ledger enforcing pre-dispatch request
 * reservations, stale dead-PID reconciliation, and audited allowance extensions.
 */
export class DurableCampaignLedger implements DurableCampaignLedgerHandle {
  readonly ledgerPath: string
  private readonly mutexPath: string

  constructor(
    private readonly campaignDir: string,
    private readonly campaignIdentity: {
      readonly campaignKey: string
      readonly sourceRepo: string
      readonly baseCommit: string
    },
  ) {
    this.ledgerPath = join(campaignDir, 'campaign-ledger.json')
    this.mutexPath = join(campaignDir, 'ledger.mutex')
  }

  private async withMutex<T>(fn: () => Promise<T>): Promise<T> {
    await mkdir(this.campaignDir, { recursive: true })
    const token = randomBytes(8).toString('hex')
    const deadline = Date.now() + 15_000

    while (true) {
      try {
        const handle = await open(this.mutexPath, 'wx')
        try {
          await handle.writeFile(
            JSON.stringify({ pid: process.pid, token, createdAt: new Date().toISOString() }),
            'utf8',
          )
        } finally {
          await handle.close()
        }
        break
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | undefined)?.code
        if (code !== 'EEXIST') throw err

        try {
          const info = JSON.parse(await readFile(this.mutexPath, 'utf8')) as {
            pid?: number
            createdAt?: string
          }
          const ageMs = info.createdAt ? Date.now() - Date.parse(info.createdAt) : Infinity
          if ((info.pid && !isProcessAlive(info.pid)) || ageMs > 15_000) {
            await unlink(this.mutexPath).catch(() => undefined)
            continue
          }
        } catch {
          // ignore corrupt/disappearing mutex
        }

        if (Date.now() > deadline) {
          throw new Error(`Timed out waiting for campaign ledger mutex at ${this.mutexPath}`)
        }
        await sleepMs(15 + Math.floor(Math.random() * 25))
      }
    }

    try {
      return await fn()
    } finally {
      try {
        const current = JSON.parse(await readFile(this.mutexPath, 'utf8')) as { token?: string }
        if (current.token === token) {
          await unlink(this.mutexPath)
        }
      } catch {
        // ignore
      }
    }
  }

  private async loadOrInitUnlocked(defaults?: {
    readonly initialAuthorizedCumulativeMaxRequests?: number
    readonly initialAuthorizedCumulativeMaxCostUsd?: number
    readonly historicalBaselineRequestsUsed?: number
    readonly historicalBaselineEstimatedCostUsd?: number
    readonly historicalUncertainOutcomesCount?: number
  }): Promise<{ state: CampaignLedgerState; modified: boolean }> {
    let state: CampaignLedgerState
    let modified = false

    if (existsSync(this.ledgerPath)) {
      const raw = JSON.parse(await readFile(this.ledgerPath, 'utf8')) as CampaignLedgerState
      state = raw
    } else {
      const histReq = defaults?.historicalBaselineRequestsUsed ?? 0
      const histCost = defaults?.historicalBaselineEstimatedCostUsd ?? 0
      const authMaxReq = defaults?.initialAuthorizedCumulativeMaxRequests ?? histReq
      state = {
        schemaVersion: '1.0',
        campaignKey: this.campaignIdentity.campaignKey,
        sourceRepo: this.campaignIdentity.sourceRepo,
        baseCommit: this.campaignIdentity.baseCommit,
        authorizedCumulativeMaxRequests: authMaxReq,
        ...(defaults?.initialAuthorizedCumulativeMaxCostUsd !== undefined
          ? { authorizedCumulativeMaxCostUsd: defaults.initialAuthorizedCumulativeMaxCostUsd }
          : {}),
        historicalBaselineRequestsUsed: histReq,
        historicalBaselineEstimatedCostUsd: histCost,
        requestsUsed: histReq,
        estimatedCostUsd: histCost,
        uncertainOutcomesCount: defaults?.historicalUncertainOutcomesCount ?? 0,
        allowanceExtensions: [],
        reservations: [],
        updatedAt: new Date().toISOString(),
      }
      modified = true
    }

    // Reconcile any reserved requests left behind by crashed/dead processes as uncertain_interrupted
    let additionalCost = 0
    let additionalUncertain = 0
    const nextReservations = state.reservations.map((res) => {
      if (res.state === 'reserved' && res.pid !== process.pid && !isProcessAlive(res.pid)) {
        modified = true
        additionalCost += res.uncertainReserveUsd
        additionalUncertain += 1
        return {
          ...res,
          state: 'uncertain_interrupted' as const,
          updatedAt: new Date().toISOString(),
        }
      }
      return res
    })

    const nextAgentSessions = (state.agentSessions ?? []).map((sess) => {
      if (sess.state === 'running' && sess.pid !== process.pid && !isProcessAlive(sess.pid)) {
        modified = true
        additionalUncertain += 1
        return {
          ...sess,
          state: 'uncertain_interrupted' as const,
          pricingStatus: 'unknown' as const,
          updatedAt: new Date().toISOString(),
        }
      }
      return sess
    })

    if (modified) {
      state = {
        ...state,
        reservations: nextReservations,
        ...(state.agentSessions !== undefined ? { agentSessions: nextAgentSessions } : {}),
        estimatedCostUsd: Number((state.estimatedCostUsd + additionalCost).toFixed(6)),
        uncertainOutcomesCount: state.uncertainOutcomesCount + additionalUncertain,
        updatedAt: new Date().toISOString(),
      }
      await writeAtomicJson(this.ledgerPath, state)
    }

    return { state, modified }
  }

  async initializeOrLoad(defaults?: {
    readonly initialAuthorizedCumulativeMaxRequests?: number
    readonly initialAuthorizedCumulativeMaxCostUsd?: number
    readonly historicalBaselineRequestsUsed?: number
    readonly historicalBaselineEstimatedCostUsd?: number
    readonly historicalUncertainOutcomesCount?: number
  }): Promise<CampaignLedgerState> {
    return this.withMutex(async () => {
      const { state } = await this.loadOrInitUnlocked(defaults)
      return state
    })
  }

  async authorizeExtension(params: {
    readonly additionalRequests: number
    readonly additionalCostUsd?: number
    readonly reason: string
    readonly runId?: string
  }): Promise<CampaignLedgerState> {
    if (!Number.isInteger(params.additionalRequests) || params.additionalRequests < 1) {
      throw new Error(`additionalRequests must be a positive integer (received ${params.additionalRequests})`)
    }
    return this.withMutex(async () => {
      const { state } = await this.loadOrInitUnlocked()
      const ext: CampaignAllowanceExtension = {
        timestamp: new Date().toISOString(),
        additionalRequests: params.additionalRequests,
        ...(params.additionalCostUsd !== undefined
          ? { additionalCostUsd: params.additionalCostUsd }
          : {}),
        reason: params.reason,
        ...(params.runId !== undefined ? { runId: params.runId } : {}),
      }
      const next: CampaignLedgerState = {
        ...state,
        authorizedCumulativeMaxRequests:
          state.authorizedCumulativeMaxRequests + params.additionalRequests,
        ...(state.authorizedCumulativeMaxCostUsd !== undefined || params.additionalCostUsd !== undefined
          ? {
              authorizedCumulativeMaxCostUsd: Number(
                (
                  (state.authorizedCumulativeMaxCostUsd ?? state.estimatedCostUsd) +
                  (params.additionalCostUsd ?? 0)
                ).toFixed(6),
              ),
            }
          : {}),
        allowanceExtensions: [...state.allowanceExtensions, ext],
        updatedAt: new Date().toISOString(),
      }
      await writeAtomicJson(this.ledgerPath, next)
      return next
    })
  }

  async reserveAttempt(params: {
    readonly providerId: string
    readonly runId: string
    readonly model: string
    readonly role?: WorkloadRole
    readonly worstCaseCostUsd?: number
    readonly uncertainReserveUsd?: number
  }): Promise<{ readonly reservationId: string; readonly state: CampaignLedgerState }> {
    return this.withMutex(async () => {
      const { state } = await this.loadOrInitUnlocked()

      if (state.requestsUsed >= state.authorizedCumulativeMaxRequests) {
        throw new NormalizedProviderError({
          code: 'budget_exceeded',
          providerId: params.providerId,
          retryable: false,
          message: `Campaign budget exhausted: ${state.requestsUsed}/${state.authorizedCumulativeMaxRequests} cumulative requests used. Explicit allowance extension is required.`,
        })
      }

      const worstCase = params.worstCaseCostUsd ?? 0
      if (
        state.authorizedCumulativeMaxCostUsd !== undefined &&
        (state.estimatedCostUsd >= state.authorizedCumulativeMaxCostUsd ||
          state.estimatedCostUsd + worstCase > state.authorizedCumulativeMaxCostUsd)
      ) {
        throw new NormalizedProviderError({
          code: 'budget_exceeded',
          providerId: params.providerId,
          retryable: false,
          message: `Campaign cost ceiling reached or insufficient reserve ($${state.estimatedCostUsd.toFixed(4)} + $${worstCase.toFixed(4)} > $${state.authorizedCumulativeMaxCostUsd.toFixed(2)}).`,
        })
      }

      const now = new Date().toISOString()
      const reservationId = `res-${Date.now()}-${randomBytes(4).toString('hex')}`
      const record: CampaignReservationRecord = {
        reservationId,
        pid: process.pid,
        runId: params.runId,
        model: params.model,
        ...(params.role !== undefined ? { role: params.role } : {}),
        state: 'reserved',
        worstCaseCostUsd: worstCase,
        uncertainReserveUsd: params.uncertainReserveUsd ?? 0.05,
        createdAt: now,
        updatedAt: now,
      }

      const next: CampaignLedgerState = {
        ...state,
        requestsUsed: state.requestsUsed + 1,
        reservations: [...state.reservations, record],
        updatedAt: now,
      }
      await writeAtomicJson(this.ledgerPath, next)
      return { reservationId, state: next }
    })
  }

  async reconcileAttempt(params: {
    readonly reservationId: string
    readonly outcome: 'succeeded' | 'failed' | 'timeout' | 'aborted'
    readonly usage?: UsageTelemetry
    readonly errorCode?: string
    readonly httpStatus?: number
    readonly errorMessage?: string
  }): Promise<CampaignLedgerState> {
    return this.withMutex(async () => {
      const { state } = await this.loadOrInitUnlocked()
      const idx = state.reservations.findIndex((r) => r.reservationId === params.reservationId)
      if (idx === -1) {
        return state
      }

      const existing = state.reservations[idx]!
      if (existing.state !== 'reserved') {
        return state
      }

      const isUncertain =
        params.outcome === 'timeout' ||
        params.outcome === 'aborted' ||
        params.usage?.isConservativeEstimate === true
      const nextState: CampaignReservationState = isUncertain
        ? 'uncertain_interrupted'
        : params.outcome === 'succeeded'
          ? 'completed'
          : 'failed'

      const costDelta =
        params.usage?.estimatedCostUsd !== undefined
          ? params.usage.estimatedCostUsd
          : isUncertain
            ? existing.uncertainReserveUsd
            : 0

      const updatedRecord: CampaignReservationRecord = {
        ...existing,
        state: nextState,
        actualCostUsd: costDelta,
        ...(params.usage !== undefined ? { usage: params.usage } : {}),
        ...(params.errorCode !== undefined ? { errorCode: params.errorCode } : {}),
        ...(params.httpStatus !== undefined ? { httpStatus: params.httpStatus } : {}),
        ...(params.errorMessage !== undefined ? { errorMessage: params.errorMessage } : {}),
        updatedAt: new Date().toISOString(),
      }

      const nextReservations = [...state.reservations]
      nextReservations[idx] = updatedRecord

      const next: CampaignLedgerState = {
        ...state,
        estimatedCostUsd: Number((state.estimatedCostUsd + costDelta).toFixed(6)),
        uncertainOutcomesCount: state.uncertainOutcomesCount + (isUncertain ? 1 : 0),
        reservations: nextReservations,
        updatedAt: new Date().toISOString(),
      }
      await writeAtomicJson(this.ledgerPath, next)
      return next
    })
  }

  async authorizeAgentExtension(params: {
    readonly additionalSessions: number
    readonly maxTurnsPerSession?: number
    readonly reason: string
    readonly runId?: string
  }): Promise<CampaignLedgerState> {
    if (!Number.isInteger(params.additionalSessions) || params.additionalSessions < 1) {
      throw new Error(
        `additionalSessions must be a positive integer (received ${params.additionalSessions})`,
      )
    }
    return this.withMutex(async () => {
      const { state } = await this.loadOrInitUnlocked()
      const ext: CampaignAgentAllowanceExtension = {
        timestamp: new Date().toISOString(),
        additionalSessions: params.additionalSessions,
        ...(params.maxTurnsPerSession !== undefined
          ? { maxTurnsPerSession: params.maxTurnsPerSession }
          : {}),
        reason: params.reason,
        ...(params.runId !== undefined ? { runId: params.runId } : {}),
      }
      const next: CampaignLedgerState = {
        ...state,
        authorizedMaxAgentSessions:
          (state.authorizedMaxAgentSessions ?? 0) + params.additionalSessions,
        agentSessionsUsed: state.agentSessionsUsed ?? 0,
        agentAllowanceExtensions: [...(state.agentAllowanceExtensions ?? []), ext],
        agentSessions: [...(state.agentSessions ?? [])],
        updatedAt: new Date().toISOString(),
      }
      await writeAtomicJson(this.ledgerPath, next)
      return next
    })
  }

  async reserveAgentSession(params: {
    readonly agentId: string
    readonly agentVersion?: string
    readonly role: string
    readonly runId: string
    readonly model?: string
    readonly maxTurns?: number
  }): Promise<{ readonly sessionReservationId: string; readonly state: CampaignLedgerState }> {
    return this.withMutex(async () => {
      const { state } = await this.loadOrInitUnlocked()
      const maxSessions = state.authorizedMaxAgentSessions ?? 0
      const usedSessions = state.agentSessionsUsed ?? 0
      if (usedSessions >= maxSessions) {
        throw new NormalizedProviderError({
          code: 'budget_exceeded',
          providerId: params.agentId,
          retryable: false,
          message: `Coding-agent session budget exhausted (${usedSessions}/${maxSessions} sessions used). Explicit --authorize-agent-sessions extension is required.`,
        })
      }

      const now = new Date().toISOString()
      const sessionReservationId = `agsess-${Date.now()}-${randomBytes(4).toString('hex')}`
      const record: CampaignAgentSessionRecord = {
        sessionReservationId,
        agentId: params.agentId,
        ...(params.agentVersion !== undefined ? { agentVersion: params.agentVersion } : {}),
        role: params.role,
        pid: process.pid,
        runId: params.runId,
        ...(params.model !== undefined ? { model: params.model } : {}),
        ...(params.maxTurns !== undefined ? { maxTurns: params.maxTurns } : {}),
        state: 'running',
        pricingStatus: 'not_reported',
        createdAt: now,
        updatedAt: now,
      }

      const next: CampaignLedgerState = {
        ...state,
        authorizedMaxAgentSessions: maxSessions,
        agentSessionsUsed: usedSessions + 1,
        agentSessions: [...(state.agentSessions ?? []), record],
        updatedAt: now,
      }
      await writeAtomicJson(this.ledgerPath, next)
      return { sessionReservationId, state: next }
    })
  }

  async reconcileAgentSession(params: {
    readonly sessionReservationId: string
    readonly outcome: 'completed' | 'failed' | 'timeout' | 'cancelled' | 'turn_limit_exceeded'
    readonly agentSessionId?: string
    readonly durationMs?: number
    readonly reportedModelRequests?: number
    readonly reportedTotalTokens?: number
    readonly reportedModels?: readonly string[]
    readonly pricingStatus: 'known' | 'unknown' | 'not_reported'
    readonly estimatedCostUsd?: number
  }): Promise<CampaignLedgerState> {
    return this.withMutex(async () => {
      const { state } = await this.loadOrInitUnlocked()
      const sessions = [...(state.agentSessions ?? [])]
      const idx = sessions.findIndex(
        (s) => s.sessionReservationId === params.sessionReservationId,
      )
      if (idx === -1) return state

      const existing = sessions[idx]!
      if (existing.state !== 'running') return state

      const isUncertain =
        params.outcome === 'timeout' ||
        params.outcome === 'cancelled' ||
        params.pricingStatus === 'unknown'
      const nextState: CampaignAgentSessionState =
        params.outcome === 'completed'
          ? 'completed'
          : params.outcome === 'timeout'
            ? 'timeout'
            : params.outcome === 'cancelled'
              ? 'cancelled'
              : params.outcome === 'turn_limit_exceeded'
                ? 'turn_limit_exceeded'
                : 'failed'

      const updated: CampaignAgentSessionRecord = {
        ...existing,
        state: nextState,
        pricingStatus: params.pricingStatus,
        ...(params.agentSessionId !== undefined ? { agentSessionId: params.agentSessionId } : {}),
        ...(params.durationMs !== undefined ? { durationMs: params.durationMs } : {}),
        ...(params.reportedModelRequests !== undefined
          ? { reportedModelRequests: params.reportedModelRequests }
          : {}),
        ...(params.reportedTotalTokens !== undefined
          ? { reportedTotalTokens: params.reportedTotalTokens }
          : {}),
        ...(params.reportedModels !== undefined ? { reportedModels: params.reportedModels } : {}),
        ...(params.estimatedCostUsd !== undefined
          ? { estimatedCostUsd: params.estimatedCostUsd }
          : {}),
        updatedAt: new Date().toISOString(),
      }
      sessions[idx] = updated

      const next: CampaignLedgerState = {
        ...state,
        uncertainOutcomesCount: state.uncertainOutcomesCount + (isUncertain ? 1 : 0),
        agentSessions: sessions,
        updatedAt: new Date().toISOString(),
      }
      await writeAtomicJson(this.ledgerPath, next)
      return next
    })
  }
}
