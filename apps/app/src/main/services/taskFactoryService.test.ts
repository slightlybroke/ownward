import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { deriveCampaignKey } from '@ownward/core/node'
import type { TaskFactory } from '@ownward/task-factory'
import { DesktopTaskFactoryService } from './taskFactoryService'

const tempDirs: string[] = []
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

describe('DesktopTaskFactoryService (mocked engine integration)', () => {
  it('enforces explicit execution approval, streams progress, supports cancellation, and reads budget/checkpoint status', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'ownward-tf-ipc-'))
    tempDirs.push(tmp)

    const campaignRoot = join(tmp, 'campaigns')
    const outDir = join(tmp, 'out')
    const sourceRepo = 'colinhacks/zod'
    const baseCommit = 'e8e206fa33ac5fe7ce20a2beb12d57b1cb3df653'
    const key = deriveCampaignKey({ sourceRepo, baseCommit })
    const campDir = join(campaignRoot, key)
    await mkdir(campDir, { recursive: true })
    await writeFile(
      join(campDir, 'campaign-ledger.json'),
      JSON.stringify({
        authorizedCumulativeMaxRequests: 68,
        requestsUsed: 41,
        estimatedCostUsd: 0.922611,
        authorizedCumulativeMaxCostUsd: 2.5,
      }),
      'utf8',
    )
    await mkdir(join(outDir, 'checkpoints', 'desktop-run'), { recursive: true })
    await writeFile(join(outDir, 'checkpoints', 'desktop-run', 'checkpoint-state.json'), '{}', 'utf8')

    const service = new DesktopTaskFactoryService({
      getProviderApiKey: async () => 'AIzaMockSecretNeverSentToRenderer',
      defaultCampaignRoot: campaignRoot,
    })

    const budget = await service.getBudgetStatus({
      repositoryPath: tmp,
      baseCommit,
      sourceRepo,
      outputDir: outDir,
      runId: 'desktop-run',
    })
    expect(budget.authorizedCumulativeMaxRequests).toBe(68)
    expect(budget.requestsUsed).toBe(41)
    expect(budget.remainingRequests).toBe(27)
    expect(budget.checkpointExists).toBe(true)

    await expect(
      service.startRun(
        {
          repositoryPath: tmp,
          baseCommit,
          sourceRepo,
          outputDir: outDir,
          runId: 'desktop-run',
          taskCount: 1,
          maxRequests: 5,
          mode: 'balanced',
          explicitlyApproved: false,
        },
        () => undefined,
      ),
    ).rejects.toThrow('Explicit user approval is required')

    const seenStages: string[] = []
    const summary = await service.startRun(
      {
        repositoryPath: tmp,
        baseCommit,
        sourceRepo,
        outputDir: outDir,
        runId: 'desktop-run',
        taskCount: 1,
        maxRequests: 5,
        mode: 'balanced',
        resume: true,
        explicitlyApproved: true,
      },
      (evt) => {
        seenStages.push(evt.stage)
      },
      {
        run: async (input) => {
          input.onProgress?.({
            runId: input.runId ?? 'desktop-run',
            stage: 'inspecting_project',
            message: 'Scanning repo',
            timestamp: new Date().toISOString(),
          })
          input.onProgress?.({
            runId: input.runId ?? 'desktop-run',
            stage: 'verifying_functionality',
            message: 'Running Harbor',
            timestamp: new Date().toISOString(),
          })
          return {
            runId: input.runId,
            resumed: input.resume === true,
            status: 'completed',
            validatedCount: 1,
            tasks: [],
            rejectedTasks: [],
            budget: {
              requestsUsed: 3,
              estimatedCostUsd: 0.01,
              uncertainOutcomesCount: 0,
            },
            checkpointStatePath: join(outDir, 'checkpoints', 'desktop-run', 'checkpoint-state.json'),
            evidencePath: join(outDir, 'factory-evidence.json'),
            reusedStages: [],
            regeneratedStages: [],
          } as unknown as ReturnType<TaskFactory['run']>
        },
      },
    )

    expect(summary.validatedCount).toBe(1)
    expect(summary.resumed).toBe(true)
    expect(seenStages).toEqual(['inspecting_project', 'verifying_functionality'])
    expect(service.cancelRun('nonexistent').cancelled).toBe(false)
  })
})
