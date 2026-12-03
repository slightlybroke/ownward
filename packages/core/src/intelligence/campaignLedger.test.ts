import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  DurableCampaignLedger,
  acquireCampaignLock,
  deriveCampaignKey,
  resolveDefaultCampaignDir,
} from './campaignLedger'
import { ExecutionBudgetTracker } from './budget'
import { NormalizedProviderError } from './types'

const THIS_DIR = dirname(fileURLToPath(import.meta.url))

interface ChildResult {
  readonly code: number | null
  readonly stdout: string
  readonly stderr: string
}

function runWorker(workerPath: string, args: readonly string[]): Promise<ChildResult> {
  return new Promise((res, rej) => {
    const child = spawn(process.execPath, [workerPath, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk)
    })
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk)
    })
    child.on('error', rej)
    child.on('close', (code) => {
      res({ code, stdout, stderr })
    })
  })
}

describe('DurableCampaignLedger & Cross-Process Execution Integrity', () => {
  const tempDirs: string[] = []
  let workerBundlePath = ''

  beforeAll(async () => {
    const helperDir = await mkdtemp(join(tmpdir(), 'ownward-campaign-worker-'))
    tempDirs.push(helperDir)
    workerBundlePath = join(helperDir, 'worker.cjs')

    const transpileToCjs = async (srcPath: string, outPath: string) => {
      const code = await readFile(srcPath, 'utf8')
      const transpiled = ts.transpileModule(code, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          esModuleInterop: true,
        },
      })
      await writeFile(outPath, transpiled.outputText, 'utf8')
    }

    await transpileToCjs(resolve(THIS_DIR, 'types.ts'), join(helperDir, 'types.js'))
    await transpileToCjs(resolve(THIS_DIR, 'campaignLedger.ts'), join(helperDir, 'campaignLedger.js'))

    const workerSrcTs = `
import { acquireCampaignLock, DurableCampaignLedger } from './campaignLedger.js'

async function main() {
  const cmd = process.argv[2]
  const payload = JSON.parse(process.argv[3] || '{}')
  const ledger = new DurableCampaignLedger(payload.campaignDir, {
    campaignKey: payload.campaignKey,
    sourceRepo: payload.sourceRepo || 'colinhacks/zod',
    baseCommit: payload.baseCommit || 'e8e206f',
  })

  if (cmd === 'hold-lock') {
    const lock = await acquireCampaignLock({
      campaignDir: payload.campaignDir,
      campaignKey: payload.campaignKey,
      runId: payload.runId,
    })
    process.stdout.write(JSON.stringify({ locked: true, pid: process.pid }) + '\\n')
    await new Promise((r) => setTimeout(r, payload.holdMs ?? 1500))
    await lock.release()
    return
  }

  if (cmd === 'try-lock') {
    try {
      const lock = await acquireCampaignLock({
        campaignDir: payload.campaignDir,
        campaignKey: payload.campaignKey,
        runId: payload.runId,
      })
      await lock.release()
      process.stdout.write(JSON.stringify({ acquired: true }) + '\\n')
    } catch (err) {
      process.stdout.write(JSON.stringify({ acquired: false, message: err instanceof Error ? err.message : String(err) }) + '\\n')
      process.exitCode = 1
    }
    return
  }

  if (cmd === 'race-reserve') {
    await ledger.initializeOrLoad({
      initialAuthorizedCumulativeMaxRequests: payload.maxRequests,
      historicalBaselineRequestsUsed: 0,
      historicalBaselineEstimatedCostUsd: 0,
    })
    try {
      const res = await ledger.reserveAttempt({
        providerId: 'gemini',
        runId: payload.runId,
        model: payload.model || 'gemini-3.8-flash',
        role: 'reference_implementation',
      })
      if (payload.holdMs) {
        await new Promise((r) => setTimeout(r, payload.holdMs))
      }
      await ledger.reconcileAttempt({
        reservationId: res.reservationId,
        outcome: 'succeeded',
        usage: {
          promptTokens: 10,
          completionTokens: 5,
          totalTokens: 15,
          estimatedCostUsd: 0.002,
          pricingStatus: 'known',
        },
      })
      process.stdout.write(JSON.stringify({ ok: true, reservationId: res.reservationId }) + '\\n')
    } catch (err) {
      process.stdout.write(JSON.stringify({ ok: false, message: err instanceof Error ? err.message : String(err) }) + '\\n')
      process.exitCode = 1
    }
    return
  }

  if (cmd === 'crash-after-reserve') {
    const lock = await acquireCampaignLock({
      campaignDir: payload.campaignDir,
      campaignKey: payload.campaignKey,
      runId: payload.runId,
    })
    void lock
    await ledger.initializeOrLoad({
      initialAuthorizedCumulativeMaxRequests: payload.maxRequests,
      historicalBaselineRequestsUsed: 0,
      historicalBaselineEstimatedCostUsd: 0,
    })
    const res = await ledger.reserveAttempt({
      providerId: 'gemini',
      runId: payload.runId,
      model: 'gemini-3.8-flash',
      uncertainReserveUsd: 0.05,
    })
    process.stdout.write(JSON.stringify({ reserved: res.reservationId, pid: process.pid }) + '\\n')
    process.exit(2)
  }
}

main().catch((err) => {
  process.stderr.write(String(err) + '\\n')
  process.exit(3)
})
`
    const transpiledWorker = ts.transpileModule(workerSrcTs, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    })
    await writeFile(workerBundlePath, transpiledWorker.outputText, 'utf8')
  })

  afterAll(async () => {
    for (const dir of tempDirs) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('derives an identical campaign key and directory regardless of runId, outputDir, or model', () => {
    const root = join(tmpdir(), 'ownward-key-root')
    const keyA = deriveCampaignKey({ sourceRepo: 'Colinhacks/Zod ', baseCommit: 'E8E206F' })
    const keyB = deriveCampaignKey({ sourceRepo: 'colinhacks/zod', baseCommit: 'e8e206f' })
    expect(keyA).toBe(keyB)
    expect(resolveDefaultCampaignDir({ sourceRepo: 'colinhacks/zod', baseCommit: 'e8e206f', campaignStoreRoot: root })).toBe(
      resolveDefaultCampaignDir({ sourceRepo: 'Colinhacks/Zod', baseCommit: 'E8E206F', campaignStoreRoot: root }),
    )
  })

  it('rejects a concurrent second OS process attempting to lock the same campaign even under a different runId', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ownward-lock-race-'))
    tempDirs.push(dir)
    const campaignKey = deriveCampaignKey({ sourceRepo: 'colinhacks/zod', baseCommit: 'c1' })

    const holder = spawn(
      process.execPath,
      [workerBundlePath, 'hold-lock', JSON.stringify({ campaignDir: dir, campaignKey, runId: 'run-alpha', holdMs: 2500 })],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )

    await new Promise<void>((res, rej) => {
      let buf = ''
      holder.stdout.on('data', (d) => {
        buf += String(d)
        if (buf.includes('"locked":true')) res()
      })
      holder.on('error', rej)
      holder.on('close', (code) => {
        if (!buf.includes('"locked":true')) rej(new Error(`Holder exited early (${code})`))
      })
    })

    const contender = await runWorker(workerBundlePath, [
      'try-lock',
      JSON.stringify({ campaignDir: dir, campaignKey, runId: 'run-beta-different-id' }),
    ])
    expect(contender.code).toBe(1)
    expect(contender.stdout).toContain('already locked by an active process')

    await new Promise<void>((res) => holder.on('close', () => res()))
  })

  it('allows strictly 1 winner when two real OS processes race concurrently for the final remaining request (1/1)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ownward-budget-race-'))
    tempDirs.push(dir)
    const campaignKey = deriveCampaignKey({ sourceRepo: 'colinhacks/zod', baseCommit: 'race1' })

    const ledger = new DurableCampaignLedger(dir, {
      campaignKey,
      sourceRepo: 'colinhacks/zod',
      baseCommit: 'race1',
    })
    await ledger.initializeOrLoad({
      initialAuthorizedCumulativeMaxRequests: 1,
      historicalBaselineRequestsUsed: 0,
      historicalBaselineEstimatedCostUsd: 0,
    })

    const [p1, p2] = await Promise.all([
      runWorker(workerBundlePath, [
        'race-reserve',
        JSON.stringify({ campaignDir: dir, campaignKey, runId: 'proc-a', model: 'gemini-3.8-flash', maxRequests: 1, holdMs: 120 }),
      ]),
      runWorker(workerBundlePath, [
        'race-reserve',
        JSON.stringify({ campaignDir: dir, campaignKey, runId: 'proc-b', model: 'gemini-3.5-flash-lite', maxRequests: 1, holdMs: 120 }),
      ]),
    ])

    const outcomes = [p1, p2]
    const successes = outcomes.filter((o) => o.code === 0)
    const failures = outcomes.filter((o) => o.code !== 0)
    expect(successes).toHaveLength(1)
    expect(failures).toHaveLength(1)
    expect(failures[0]?.stdout).toContain('Campaign budget exhausted')

    const finalState = await ledger.initializeOrLoad()
    expect(finalState.requestsUsed).toBe(1)
    expect(finalState.authorizedCumulativeMaxRequests).toBe(1)
    expect(finalState.reservations).toHaveLength(1)
    expect(finalState.reservations[0]?.state).toBe('completed')
  })

  it('reclaims a dead-PID active.lock and converts abandoned reserved request into uncertain_interrupted on restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ownward-crash-'))
    tempDirs.push(dir)
    const campaignKey = deriveCampaignKey({ sourceRepo: 'colinhacks/zod', baseCommit: 'crash1' })

    const crashRes = await runWorker(workerBundlePath, [
      'crash-after-reserve',
      JSON.stringify({ campaignDir: dir, campaignKey, runId: 'crashed-run', maxRequests: 3 }),
    ])
    expect(crashRes.code).toBe(2)
    expect(existsSync(join(dir, 'active.lock'))).toBe(true)

    // Dead PID lock is cleanly reclaimed
    const lock = await acquireCampaignLock({
      campaignDir: dir,
      campaignKey,
      runId: 'recovery-run',
    })
    try {
      const ledger = new DurableCampaignLedger(dir, {
        campaignKey,
        sourceRepo: 'colinhacks/zod',
        baseCommit: 'crash1',
      })
      const recovered = await ledger.initializeOrLoad()
      expect(recovered.requestsUsed).toBe(1)
      expect(recovered.uncertainOutcomesCount).toBe(1)
      expect(recovered.estimatedCostUsd).toBe(0.05)
      expect(recovered.reservations[0]?.state).toBe('uncertain_interrupted')
    } finally {
      await lock.release()
    }
    expect(existsSync(join(dir, 'active.lock'))).toBe(false)
  })

  it('enforces pre-dispatch budget, timeout uncertain accounting, and explicit audited extension via ExecutionBudgetTracker', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ownward-tracker-'))
    tempDirs.push(dir)
    const campaignKey = deriveCampaignKey({ sourceRepo: 'colinhacks/zod', baseCommit: 'ext1' })
    const ledger = new DurableCampaignLedger(dir, {
      campaignKey,
      sourceRepo: 'colinhacks/zod',
      baseCommit: 'ext1',
    })
    await ledger.initializeOrLoad({
      initialAuthorizedCumulativeMaxRequests: 1,
      historicalBaselineRequestsUsed: 0,
      historicalBaselineEstimatedCostUsd: 0,
    })

    const trackerA = new ExecutionBudgetTracker({
      maxRequests: 1,
      uncertainAttemptReserveUsd: 0.05,
      durableCampaign: { ledger, runId: 'run-1' },
    })

    let outboundDispatches = 0
    const res1 = await trackerA.reserveAttempt('gemini', undefined, { model: 'gemini-3.8-flash' })
    outboundDispatches += 1
    await trackerA.reconcileAttempt(res1, {
      model: 'gemini-3.8-flash',
      outcome: 'timeout',
    })
    expect(trackerA.snapshot().uncertainOutcomesCount).toBe(1)
    expect(trackerA.snapshot().estimatedCostUsd).toBe(0.05)

    // Second dispatch on another runId/tracker shares the exhausted campaign ceiling -> 0 dispatches!
    const trackerB = new ExecutionBudgetTracker({
      maxRequests: 99,
      durableCampaign: { ledger, runId: 'run-2-bypass-attempt' },
    })
    await expect(
      trackerB.reserveAttempt('gemini', undefined, { model: 'gemini-3.5-flash-lite' }),
    ).rejects.toThrowError(NormalizedProviderError)
    expect(outboundDispatches).toBe(1)

    // Explicit audited extension raises ceiling with audit log entry
    const extended = await ledger.authorizeExtension({
      additionalRequests: 2,
      additionalCostUsd: 0.25,
      reason: 'User approved 2 extra requests for recovery',
      runId: 'run-3',
    })
    expect(extended.authorizedCumulativeMaxRequests).toBe(3)
    expect(extended.allowanceExtensions).toHaveLength(1)
    expect(extended.allowanceExtensions[0]?.reason).toBe('User approved 2 extra requests for recovery')

    const res2 = await trackerB.reserveAttempt('gemini', undefined, { model: 'gemini-3.5-flash-lite' })
    expect(res2).toBeDefined()
    const rawSaved = JSON.parse(await readFile(ledger.ledgerPath, 'utf8')) as {
      requestsUsed: number
      authorizedCumulativeMaxRequests: number
      allowanceExtensions: Array<{ reason: string }>
    }
    expect(rawSaved.requestsUsed).toBe(2)
    expect(rawSaved.authorizedCumulativeMaxRequests).toBe(3)
    expect(rawSaved.allowanceExtensions[0]?.reason).toContain('User approved 2 extra requests')
  })

  it('never steals active.lock from an alive PID even when heartbeatAt is stale', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ownward-stale-hb-'))
    tempDirs.push(dir)
    const campaignKey = deriveCampaignKey({ sourceRepo: 'colinhacks/zod', baseCommit: 'hb1' })

    const holder = spawn(
      process.execPath,
      [workerBundlePath, 'hold-lock', JSON.stringify({ campaignDir: dir, campaignKey, runId: 'run-live', holdMs: 2500 })],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )

    await new Promise<void>((res, rej) => {
      let buf = ''
      holder.stdout.on('data', (d) => {
        buf += String(d)
        if (buf.includes('"locked":true')) res()
      })
      holder.on('error', rej)
      holder.on('close', (code) => {
        if (!buf.includes('"locked":true')) rej(new Error(`Holder exited early (${code})`))
      })
    })

    // Backdate heartbeatAt to simulate an overloaded live process whose heartbeat delayed beyond staleLockMs
    const lockPath = join(dir, 'active.lock')
    const rawLock = JSON.parse(await readFile(lockPath, 'utf8')) as Record<string, unknown>
    rawLock['heartbeatAt'] = new Date(Date.now() - 600_000).toISOString()
    await writeFile(lockPath, JSON.stringify(rawLock, null, 2), 'utf8')

    await expect(
      acquireCampaignLock({
        campaignDir: dir,
        campaignKey,
        runId: 'thief-run',
        staleLockMs: 5_000,
      }),
    ).rejects.toThrowError(/already locked by an active process/)

    await new Promise<void>((res) => holder.on('close', () => res()))
  })

  it('tracks coding-agent sessions separately without modifying direct API request counters', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ownward-agent-ledger-'))
    tempDirs.push(dir)
    const campaignKey = deriveCampaignKey({ sourceRepo: 'colinhacks/zod', baseCommit: 'ag1' })
    const ledger = new DurableCampaignLedger(dir, {
      campaignKey,
      sourceRepo: 'colinhacks/zod',
      baseCommit: 'ag1',
    })
    await ledger.initializeOrLoad({
      initialAuthorizedCumulativeMaxRequests: 42,
      historicalBaselineRequestsUsed: 41,
      historicalBaselineEstimatedCostUsd: 0.922611,
    })

    // Fail closed when authorizedMaxAgentSessions defaults to 0
    await expect(
      ledger.reserveAgentSession({
        agentId: 'gemini-cli',
        role: 'test_authoring',
        runId: 'agent-run-1',
      }),
    ).rejects.toThrowError(NormalizedProviderError)

    const extState = await ledger.authorizeAgentExtension({
      additionalSessions: 2,
      maxTurnsPerSession: 12,
      reason: 'Authorize 2 offline test agent sessions',
      runId: 'agent-run-1',
    })
    expect(extState.authorizedMaxAgentSessions).toBe(2)
    expect(extState.requestsUsed).toBe(41)
    expect(extState.authorizedCumulativeMaxRequests).toBe(42)

    const res1 = await ledger.reserveAgentSession({
      agentId: 'gemini-cli',
      agentVersion: '0.12.0',
      role: 'test_authoring',
      runId: 'agent-run-1',
      model: 'gemini-3.5-flash-lite',
      maxTurns: 12,
    })
    const rec1 = await ledger.reconcileAgentSession({
      sessionReservationId: res1.sessionReservationId,
      outcome: 'completed',
      agentSessionId: 'cli-sess-1',
      durationMs: 4200,
      reportedModelRequests: 3,
      reportedTotalTokens: 2100,
      reportedModels: ['gemini-3.5-flash-lite'],
      pricingStatus: 'not_reported',
    })
    expect(rec1.agentSessionsUsed).toBe(1)
    expect(rec1.requestsUsed).toBe(41) // direct API counter completely untouched
    expect(rec1.agentSessions?.[0]?.reportedModelRequests).toBe(3)
    expect(rec1.agentSessions?.[0]?.estimatedCostUsd).toBeUndefined()
  })
})
