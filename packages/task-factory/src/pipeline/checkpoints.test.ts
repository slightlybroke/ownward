import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ExecutionBudgetTracker,
  NormalizedProviderError,
  type CompletionRequest,
  type CompletionResponse,
  type IntelligenceProvider,
} from '@ownward/core'
import type { HarborValidationResult, HarborValidator } from '@ownward/harbor'
import { TaskFactory } from './factory'
import { TaskCheckpointStore, invalidateCandidateDownstream, type CandidateCheckpoint } from './checkpoints'
import { verifyCandidateBaselineNovelty } from './novelty'
import { inspectRepository } from '../repo/repositoryIntelligence'

const execFileAsync = promisify(execFile)
const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

async function createSampleGitRepo(): Promise<{ repoDir: string; commit: string }> {
  const repoDir = await mkdtemp(join(tmpdir(), 'ownward-cp-repo-'))
  tempDirs.push(repoDir)
  await mkdir(join(repoDir, 'src'), { recursive: true })
  await writeFile(
    join(repoDir, 'package.json'),
    JSON.stringify({ name: 'sample-cp-lib', version: '1.0.0', scripts: { test: 'vitest run' }, devDependencies: { vitest: '^3.0.0' } }, null, 2),
    'utf8',
  )
  await writeFile(join(repoDir, 'src', 'index.ts'), 'export const VERSION = "1.0.0";\n', 'utf8')
  await writeFile(
    join(repoDir, 'src', 'index.test.ts'),
    'import { describe, expect, it } from "vitest";\nimport { VERSION } from "./index";\ndescribe("index", () => { it("version", () => expect(VERSION).toBe("1.0.0")); });\n',
    'utf8',
  )
  await execFileAsync('git', ['init', repoDir])
  await execFileAsync('git', ['-C', repoDir, 'config', 'user.email', 'test@ownward.dev'])
  await execFileAsync('git', ['-C', repoDir, 'config', 'user.name', 'Ownward Test'])
  await execFileAsync('git', ['-C', repoDir, 'add', '.'])
  await execFileAsync('git', ['-C', repoDir, 'commit', '-m', 'Initial baseline'])
  const { stdout } = await execFileAsync('git', ['-C', repoDir, 'rev-parse', 'HEAD'])
  return { repoDir, commit: stdout.trim() }
}

function makeMockValidation(mode: 'nop' | 'oracle', passed: boolean, reward: number): HarborValidationResult {
  return {
    mode,
    taskSlug: 'add-trim-lines',
    status: passed ? 'passed' : 'failed',
    reward,
    passed,
    exitCode: passed ? 0 : 1,
    durationMs: 10,
    outputDir: '/tmp/harbor-run',
    stdout: '',
    stderr: '',
    ranAt: new Date().toISOString(),
  }
}

function buildPayload(role: string | undefined): unknown {
  if (role === 'repository_discovery') {
    return {
      candidates: [
        {
          slug: 'add-trim-lines',
          title: 'Add trimLines string utility',
          category: 'utility-helper',
          rationale: 'Provides newline trimming cleanly.',
          targetFiles: ['src/index.ts'],
          existingRelatedTestFiles: ['src/index.test.ts'],
          absentFromBaselineConfirmation: 'Not in src/index.ts',
          estimatedDifficulty: 'medium',
        },
      ],
    }
  }
  if (role === 'requirements_generation') {
    return {
      title: 'Add trimLines utility',
      objective: 'Provide a newline-trimming trimLines helper in src/index.ts.',
      requirements: ['Export trimLines(input: string): string', 'Preserve existing VERSION constant'],
      publicApiSurface: ['trimLines'],
      edgeCases: ['Empty string returns empty string', 'Single line trims outer whitespace'],
      nonGoals: ['Multi-locale normalization'],
      instructionMarkdown:
        '# Add `trimLines`\n\nExport `trimLines(input: string): string` from `src/index.ts` that trims leading and trailing whitespace cleanly.',
    }
  }
  if (role === 'test_generation') {
    return {
      testFiles: [
        {
          testFileName: 'trim.test.ts',
          repoRelativeDestinationPath: 'src/trim.test.ts',
          content:
            'import { expect, test } from "vitest";\nimport { trimLines } from "./index";\ntest("trimLines trims edges", () => { expect(trimLines("  abc  ")).toBe("abc"); });\n',
        },
      ],
      failToPassIdentifiers: ['src/trim.test.ts'],
      passToPassTestFiles: ['src/index.test.ts'],
      coverageNotes: 'Covers trimLines positive and empty boundary cases cleanly.',
    }
  }
  if (role === 'reference_implementation') {
    return {
      summary: 'Added trimLines export to src/index.ts cleanly.',
      fileUpdates: [
        {
          path: 'src/index.ts',
          action: 'modify',
          content: 'export const VERSION = "1.0.0";\nexport function trimLines(v: string): string { return v.trim(); }\n',
        },
      ],
    }
  }
  return {
    approved: true,
    leaksSolutionDetailsToTestsOrInstruction: false,
    contradictsRequirements: false,
    issues: [],
    summary: 'Specification, tests, and implementation align cleanly.',
  }
}

describe('TaskFactory checkpointing, resume & downstream invalidation', () => {
  it('pauses cleanly on provider_overloaded without rejecting candidate, then resumes skipping completed stages', async () => {
    const { repoDir, commit } = await createSampleGitRepo()
    const outDir = await mkdtemp(join(tmpdir(), 'ownward-cp-out-'))
    tempDirs.push(outDir)

    let failTestStageOnce = true
    const calledRolesRun1: string[] = []
    const calledRolesRun2: string[] = []

    const makeProvider = (rolesLog: string[], budget: ExecutionBudgetTracker): IntelligenceProvider => ({
      id: 'gemini',
      displayName: 'Gemini',
      isConfigured: () => true,
      recommendedModel: () => 'gemini-3.8-flash',
      complete: async <T>(req: CompletionRequest<T>): Promise<CompletionResponse<T>> => {
        budget.assertCanAttempt('gemini')
        rolesLog.push(req.role ?? 'unknown')
        if (failTestStageOnce && req.role === 'test_generation') {
          failTestStageOnce = false
          budget.recordAttempt({ model: 'gemini-3.8-flash', role: req.role, outcome: 'failed' })
          throw new NormalizedProviderError({
            code: 'provider_overloaded',
            providerId: 'gemini',
            httpStatus: 503,
            retryable: true,
            message: 'HTTP 503 UNAVAILABLE',
          })
        }
        const payload = buildPayload(req.role)
        const usage = { promptTokens: 50, completionTokens: 25, totalTokens: 75, estimatedCostUsd: 0.001, pricingStatus: 'known' as const }
        budget.recordAttempt({
          model: 'gemini-3.8-flash',
          ...(req.role !== undefined ? { role: req.role } : {}),
          outcome: 'succeeded',
          usage,
        })
        return {
          content: JSON.stringify(payload),
          parsed: req.responseSchema?.validate ? req.responseSchema.validate(payload) : (payload as T),
          model: 'gemini-3.8-flash',
          providerId: 'gemini',
          finishReason: 'stop',
          attempts: 1,
          durationMs: 2,
          usage,
        }
      },
    })

    const mockValidator = {
      lint: async () => [],
      runBothChecks: async () => [makeMockValidation('nop', true, 0), makeMockValidation('oracle', true, 1)] as const,
    } as unknown as HarborValidator

    const runId = 'cp-resume-test'
    const budget1 = new ExecutionBudgetTracker({ maxRequests: 10 })
    const factory1 = new TaskFactory({ provider: makeProvider(calledRolesRun1, budget1), harborValidator: mockValidator, budgetTracker: budget1 })
    const res1 = await factory1.run({
      repositoryPath: repoDir,
      baseCommit: commit,
      sourceRepo: 'ownward/cp-lib',
      runId,
      taskCount: 1,
      outputDir: outDir,
      providerId: 'gemini',
      model: 'gemini-3.8-flash',
      mode: 'balanced',
    })

    expect(res1.status).toBe('paused_provider_unavailable')
    expect(res1.rejectedTasks).toHaveLength(0)
    expect(calledRolesRun1).toEqual(['repository_discovery', 'requirements_generation', 'test_generation'])

    const budget2 = new ExecutionBudgetTracker({ maxRequests: 10 })
    const factory2 = new TaskFactory({ provider: makeProvider(calledRolesRun2, budget2), harborValidator: mockValidator, budgetTracker: budget2 })
    const res2 = await factory2.run({
      repositoryPath: repoDir,
      baseCommit: commit,
      sourceRepo: 'ownward/cp-lib',
      runId,
      resume: true,
      taskCount: 1,
      outputDir: outDir,
      providerId: 'gemini',
      model: 'gemini-3.8-flash',
      mode: 'balanced',
    })

    expect(res2.resumed).toBe(true)
    expect(res2.status).toBe('completed')
    expect(res2.validatedCount).toBe(1)
    expect(res2.reusedStages).toContain('feature_discovery')
    expect(res2.reusedStages).toContain('add-trim-lines:requirements_generation')
    expect(calledRolesRun2).toEqual(['test_generation', 'reference_implementation', 'critical_review'])
  })

  it('invalidates downstream checkpoints cleanly and ignores corrupted checkpoint JSON', async () => {
    const dummyEnv = {
      runId: 'r1',
      sourceRepo: 'a/b',
      baseCommit: 'abc',
      stage: 'requirements_generation',
      inputHash: 'a'.repeat(32),
      outputHash: 'b'.repeat(32),
      providerId: 'gemini',
      model: 'gemini-3.8-flash',
      promptVersion: 'v1',
      validationStatus: 'valid' as const,
      timestamp: new Date().toISOString(),
      data: {
        title: 't',
        instructionMarkdown: 'm',
        acceptanceCriteria: ['a'],
        edgeCases: [],
        nonGoals: [],
      },
    }
    const cand = {
      slug: 's1',
      requirements: dummyEnv,
      tests: dummyEnv,
      implementation: dummyEnv,
      packaging: dummyEnv,
      validation: dummyEnv,
      repairHistory: [],
    } as unknown as CandidateCheckpoint

    const afterTestsChange = invalidateCandidateDownstream(cand, 'test_generation')
    expect(afterTestsChange.requirements).toBeDefined()
    expect(afterTestsChange.implementation).toBeDefined() // Independent impl preserved!
    expect(afterTestsChange.tests).toBeUndefined()
    expect(afterTestsChange.packaging).toBeUndefined()
    expect(afterTestsChange.validation).toBeUndefined()

    const afterReqChange = invalidateCandidateDownstream(cand, 'requirements_generation')
    expect(afterReqChange.requirements).toBeUndefined()
    expect(afterReqChange.implementation).toBeUndefined()
    expect(afterReqChange.tests).toBeUndefined()

    const cpDir = await mkdtemp(join(tmpdir(), 'ownward-corrupt-cp-'))
    tempDirs.push(cpDir)
    const store = new TaskCheckpointStore(cpDir, 'bad-run')
    await mkdir(join(cpDir, 'checkpoints', 'bad-run'), { recursive: true })
    await writeFile(store.stateFilePath, '{ truncated corrupt json', 'utf8')
    const loaded = await store.loadOrCreate({ sourceRepo: 'a/b', baseCommit: '123', resume: true })
    expect(loaded.resumed).toBe(false)
    expect(await readFile(store.stateFilePath, 'utf8')).toContain('truncated')
  })

  it('rejects candidates already present in baseline source without calling LLM stages and defers recoverable truncation', async () => {
    const repoDir = await mkdtemp(join(tmpdir(), 'ownward-novelty-repo-'))
    tempDirs.push(repoDir)
    await mkdir(join(repoDir, 'src'), { recursive: true })
    await writeFile(join(repoDir, 'package.json'), JSON.stringify({ name: 'nov-lib' }), 'utf8')
    await writeFile(
      join(repoDir, 'src', 'formats.ts'),
      'export const base64 = /^[A-Za-z0-9+/=]+$/;\nexport function base64url(s: string) { return s; }\n',
      'utf8',
    )
    await execFileAsync('git', ['init', repoDir])
    await execFileAsync('git', ['-C', repoDir, 'config', 'user.email', 't@t.dev'])
    await execFileAsync('git', ['-C', repoDir, 'config', 'user.name', 'Test'])
    await execFileAsync('git', ['-C', repoDir, 'add', '.'])
    await execFileAsync('git', ['-C', repoDir, 'commit', '-m', 'init'])
    const { stdout: sha } = await execFileAsync('git', ['-C', repoDir, 'rev-parse', 'HEAD'])

    const snap = await inspectRepository({ repositoryPath: repoDir, expectedCommit: sha.trim() })
    const dupCheck = await verifyCandidateBaselineNovelty({
      snapshot: snap,
      candidate: {
        slug: 'base64-string-checks',
        title: 'Add Base64 and Base64URL Validation Checks',
        category: 'validation',
        rationale: 'Add base64 checks',
        targetFiles: ['src/formats.ts'],
        existingRelatedTestFiles: ['src/formats.test.ts'],
        absentFromBaselineConfirmation: 'Not present',
        estimatedDifficulty: 'medium',
      },
      requirements: {
        title: 'Add Base64 and Base64URL Checks',
        objective: 'Validate base64 and base64url strings cleanly.',
        requirements: ['Export base64 regex', 'Export base64url helper'],
        publicApiSurface: ['export const base64', 'export function base64url(s: string)'],
        edgeCases: ['Empty string', 'Invalid padding'],
        nonGoals: ['Decoding'],
        instructionMarkdown: '# Base64\n\nImplement base64 and base64url.',
      },
    })
    expect(dupCheck.novel).toBe(false)
    expect(dupCheck.matchedSymbols.length).toBeGreaterThanOrEqual(2)

    const outDir = await mkdtemp(join(tmpdir(), 'ownward-defer-out-'))
    tempDirs.push(outDir)
    const budget = new ExecutionBudgetTracker({ maxRequests: 5 })
    const truncProvider: IntelligenceProvider = {
      id: 'gemini',
      displayName: 'Gemini',
      isConfigured: () => true,
      recommendedModel: () => 'gemini-3.8-flash',
      complete: async <T>(req: CompletionRequest<T>): Promise<CompletionResponse<T>> => {
        budget.assertCanAttempt('gemini')
        if (req.role === 'test_generation') {
          budget.recordAttempt({ model: 'gemini-3.8-flash', role: req.role, outcome: 'failed' })
          throw new NormalizedProviderError({
            code: 'output_truncated',
            providerId: 'gemini',
            retryable: false,
            message: 'Response truncated at maxOutputTokens',
          })
        }
        const payload = buildPayload(req.role)
        const usage = { promptTokens: 20, completionTokens: 10, totalTokens: 30, estimatedCostUsd: 0.001, pricingStatus: 'known' as const }
        budget.recordAttempt({
          model: 'gemini-3.8-flash',
          ...(req.role !== undefined ? { role: req.role } : {}),
          outcome: 'succeeded',
          usage,
        })
        return {
          content: JSON.stringify(payload),
          parsed: req.responseSchema?.validate ? req.responseSchema.validate(payload) : (payload as T),
          model: 'gemini-3.8-flash',
          providerId: 'gemini',
          finishReason: 'stop',
          attempts: 1,
          durationMs: 1,
          usage,
        }
      },
    }
    const mockValidator = {
      lint: async () => [],
      runBothChecks: async () => [makeMockValidation('nop', true, 0), makeMockValidation('oracle', true, 1)] as const,
    } as unknown as HarborValidator
    const factory = new TaskFactory({ provider: truncProvider, harborValidator: mockValidator, budgetTracker: budget })
    const res = await factory.run({
      repositoryPath: repoDir,
      baseCommit: sha.trim(),
      sourceRepo: 'ownward/nov-lib',
      taskCount: 1,
      outputDir: outDir,
      providerId: 'gemini',
      model: 'gemini-3.8-flash',
      mode: 'balanced',
    })
    expect(res.rejectedTasks).toHaveLength(0)
    expect(res.deferredTasks).toHaveLength(1)
    expect(res.deferredTasks?.[0]?.acceptanceStatus).toBe('deferred_recoverable')
    expect(res.deferredTasks?.[0]?.outcomeClassification).toBe('output_truncated')
  })

  it('switches once to eligible Free Tier fallback model on transient overload and validates Harbor before advisory review', async () => {
    const { repoDir, commit } = await createSampleGitRepo()
    const outDir = await mkdtemp(join(tmpdir(), 'ownward-fb-out-'))
    tempDirs.push(outDir)

    const invokedModels: Array<{ role: string; model: string }> = []
    const budget = new ExecutionBudgetTracker({ maxRequests: 5 })
    const fbProvider: IntelligenceProvider = {
      id: 'gemini',
      displayName: 'Gemini',
      isConfigured: () => true,
      recommendedModel: () => 'gemini-3.8-flash',
      getModelCapabilities: (modelId) => ({
        id: `models/${modelId}`,
        normalizedId: modelId,
        providerId: 'gemini',
        displayName: modelId,
        lifecycleStatus: 'stable',
        supportedGenerationMethods: ['generateContent'],
        supportsText: true,
        supportsStructuredOutput: true,
        supportsToolCalling: true,
        supportsStreaming: true,
        audioCapabilities: { input: false, output: false, realtimeLive: false, transcription: false, tts: false },
        supportsThinking: true,
        pricingStatus: 'known',
        pricing: { freeTierAvailable: modelId !== 'paid-only-model' },
        compatibility: { compatible: true, reasons: [] },
      }),
      complete: async <T>(req: CompletionRequest<T>): Promise<CompletionResponse<T>> => {
        budget.assertCanAttempt('gemini')
        const usedModel = req.model ?? 'gemini-3.8-flash'
        invokedModels.push({ role: req.role ?? 'unknown', model: usedModel })
        if (req.role === 'reference_implementation' && usedModel === 'gemini-3.8-flash') {
          budget.recordAttempt({ model: usedModel, role: req.role, outcome: 'failed' })
          throw new NormalizedProviderError({
            code: 'provider_overloaded',
            providerId: 'gemini',
            httpStatus: 503,
            retryable: true,
            message: 'HTTP 503 overloaded',
          })
        }
        const payload = buildPayload(req.role)
        const usage = { promptTokens: 20, completionTokens: 10, totalTokens: 30, estimatedCostUsd: 0.001, pricingStatus: 'known' as const }
        budget.recordAttempt({
          model: usedModel,
          ...(req.role !== undefined ? { role: req.role } : {}),
          outcome: 'succeeded',
          usage,
        })
        return {
          content: JSON.stringify(payload),
          parsed: req.responseSchema?.validate ? req.responseSchema.validate(payload) : (payload as T),
          model: usedModel,
          providerId: 'gemini',
          finishReason: 'stop',
          attempts: 1,
          durationMs: 1,
          usage,
        }
      },
    }

    const mockValidator = {
      lint: async () => [],
      runBothChecks: async () => [makeMockValidation('nop', true, 0), makeMockValidation('oracle', true, 1)] as const,
    } as unknown as HarborValidator

    const factory = new TaskFactory({ provider: fbProvider, harborValidator: mockValidator, budgetTracker: budget })
    const res = await factory.run({
      repositoryPath: repoDir,
      baseCommit: commit,
      sourceRepo: 'ownward/fb-lib',
      taskCount: 1,
      outputDir: outDir,
      providerId: 'gemini',
      model: 'gemini-3.8-flash',
      fallbackModels: ['paid-only-model', 'gemini-3.5-flash-lite'],
      freeTierOnly: true,
      mode: 'balanced',
    })

    expect(res.validatedCount).toBe(1)
    expect(invokedModels).toEqual([
      { role: 'repository_discovery', model: 'gemini-3.8-flash' },
      { role: 'requirements_generation', model: 'gemini-3.8-flash' },
      { role: 'test_generation', model: 'gemini-3.8-flash' },
      { role: 'reference_implementation', model: 'gemini-3.8-flash' },
      { role: 'reference_implementation', model: 'gemini-3.5-flash-lite' },
    ])
    const implStageProv = res.tasks[0]?.provenance?.stages.find((s) => s.role === 'reference_implementation')
    expect(implStageProv?.model).toBe('gemini-3.5-flash-lite')
  })

  it('rejects concurrent TaskFactory.run on the same campaign even with different runId, outputDir, and model', async () => {
    const { repoDir, commit } = await createSampleGitRepo()
    const outA = await mkdtemp(join(tmpdir(), 'ownward-conc-a-'))
    const outB = await mkdtemp(join(tmpdir(), 'ownward-conc-b-'))
    const sharedCampaignDir = await mkdtemp(join(tmpdir(), 'ownward-conc-camp-'))
    tempDirs.push(outA, outB, sharedCampaignDir)

    let releaseFirst!: () => void
    const firstEntered = new Promise<void>((res) => {
      let gateOpen = false
      const waitGate = new Promise<void>((r) => {
        releaseFirst = r
      })
      void waitGate
      if (!gateOpen) {
        gateOpen = true
        setImmediate(res)
      }
    })
    void firstEntered

    let resolveDiscoveryGate!: () => void
    const discoveryGate = new Promise<void>((r) => {
      resolveDiscoveryGate = r
    })
    let markDiscoveryStarted!: () => void
    const discoveryStarted = new Promise<void>((r) => {
      markDiscoveryStarted = r
    })

    const mockValidator = {
      lint: async () => [],
      runBothChecks: async () => [makeMockValidation('nop', true, 0), makeMockValidation('oracle', true, 1)] as const,
    } as unknown as HarborValidator

    const providerA: IntelligenceProvider = {
      id: 'gemini',
      displayName: 'Gemini',
      isConfigured: () => true,
      recommendedModel: () => 'gemini-3.8-flash',
      complete: async <T>(req: CompletionRequest<T>): Promise<CompletionResponse<T>> => {
        if (req.role === 'repository_discovery') {
          markDiscoveryStarted()
          await discoveryGate
        }
        const payload = buildPayload(req.role)
        return {
          content: JSON.stringify(payload),
          parsed: req.responseSchema?.validate ? req.responseSchema.validate(payload) : (payload as T),
          model: req.model ?? 'gemini-3.8-flash',
          providerId: 'gemini',
          finishReason: 'stop',
          attempts: 1,
          durationMs: 1,
          usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, estimatedCostUsd: 0.001, pricingStatus: 'known' },
        }
      },
    }

    const factoryA = new TaskFactory({ provider: providerA, harborValidator: mockValidator })
    const factoryB = new TaskFactory({ provider: providerA, harborValidator: mockValidator })

    const runA = factoryA.run({
      repositoryPath: repoDir,
      baseCommit: commit,
      sourceRepo: 'ownward/conc-lib',
      taskCount: 1,
      outputDir: outA,
      campaignDir: sharedCampaignDir,
      runId: 'run-alpha',
      model: 'gemini-3.8-flash',
      providerId: 'gemini',
      mode: 'balanced',
    })

    await discoveryStarted

    await expect(
      factoryB.run({
        repositoryPath: repoDir,
        baseCommit: commit,
        sourceRepo: 'ownward/conc-lib',
        taskCount: 1,
        outputDir: outB,
        campaignDir: sharedCampaignDir,
        runId: 'run-beta-different',
        model: 'gemini-3.5-flash-lite',
        providerId: 'gemini',
        mode: 'balanced',
      }),
    ).rejects.toThrowError(/already locked by an active process/)

    resolveDiscoveryGate()
    releaseFirst?.()
    const resA = await runA
    expect(resA.validatedCount).toBe(1)
  })

  it('skips deferred_defect candidates without LLM calls and blocks ungrounded verifier imports before reference_implementation', async () => {
    const { repoDir, commit } = await createSampleGitRepo()
    const outDir = await mkdtemp(join(tmpdir(), 'ownward-def-out-'))
    tempDirs.push(outDir)

    const { verifyGeneratedTestsLocally } = await import('./packaging')
    const { inspectRepository } = await import('../repo/repositoryIntelligence')
    const { selectDiverseCandidates } = await import('./diversity')
    const snap = await inspectRepository({ repositoryPath: repoDir, expectedCommit: commit })
    const badCheck = await verifyGeneratedTestsLocally(
      {
        testFiles: [
          {
            testFileName: 'bad.test.ts',
            repoRelativeDestinationPath: 'src/bad.test.ts',
            content: 'import { expect, test } from "vitest";\nimport { x } from "./missing-module.js";\ntest("a", () => { expect(x).toBe(1); });\n',
          },
        ],
        failToPassIdentifiers: ['a'],
        passToPassTestFiles: ['src/index.test.ts'],
        coverageNotes: 'bad import test',
      },
      snap,
    )
    expect(badCheck.valid).toBe(false)
    expect(badCheck.errors[0]).toContain('ungrounded relative import')

    const badNsCheck = await verifyGeneratedTestsLocally(
      {
        testFiles: [
          {
            testFileName: 'ns.test.ts',
            repoRelativeDestinationPath: 'src/ns.test.ts',
            content: 'import { expect, test } from "vitest";\nimport * as z from "./index.js";\ntest("n", () => { expect(z.number()).toBeDefined(); });\n',
          },
        ],
        failToPassIdentifiers: ['n'],
        passToPassTestFiles: ['src/index.test.ts'],
        coverageNotes: 'namespace mismatch',
      },
      snap,
    )
    expect(badNsCheck.valid).toBe(false)
    expect(badNsCheck.errors[0]).toContain('does not export "number"')

    const ranked = selectDiverseCandidates(
      [
        {
          slug: 'oversized-broken',
          title: 'Broken oversized feature',
          category: 'validation',
          rationale: 'Has missing target',
          targetFiles: ['src/index.ts', 'src/missing.ts', 'src/a.ts', 'src/b.ts', 'src/c.ts'],
          existingRelatedTestFiles: ['src/index.test.ts'],
          absentFromBaselineConfirmation: 'absent',
          estimatedDifficulty: 'hard',
        },
        {
          slug: 'compact-valid',
          title: 'Compact valid feature',
          category: 'validation',
          rationale: 'Compact scope',
          targetFiles: ['src/index.ts'],
          existingRelatedTestFiles: ['src/index.test.ts'],
          absentFromBaselineConfirmation: 'absent',
          estimatedDifficulty: 'medium',
        },
      ],
      2,
      new Set(),
      {
        remainingRequests: 5,
        sourceFiles: new Set(snap.sourceFiles.map((f) => f.path)),
        deferredOrFailedSlugs: new Set(['oversized-broken']),
      },
    )
    expect(ranked[0]?.slug).toBe('compact-valid')
  })

  it('orchestrates isolated test_authoring and reference_implementation coding agents and routes verifier_defect repairs to tests only', async () => {
    const { repoDir, commit } = await createSampleGitRepo()
    const outDir = await mkdtemp(join(tmpdir(), 'ownward-agent-tf-out-'))
    tempDirs.push(outDir)

    const { writeFile: writeFsFile, mkdir: mkFsDir } = await import('node:fs/promises')
    const { classifyHarborValidationFailure } = await import('./classifier')
    const cls = classifyHarborValidationFailure({
      oracleResult: {
        ...makeMockValidation('oracle', false, 0),
        verifierStdout:
          'VERIFIER_SUMMARY regPassed=513/513 regOk=true featPassed=0/3 reward=0\n[feature failures]\nz.clamp: TypeError: __vite_ssr_import_1__.number is not a function',
      },
    })
    expect(cls?.category).toBe('verifier_defect')
    expect(cls?.recommendedTarget).toBe('tests')

    const seenRoles: Array<{ role: string; workingDir: string }> = []
    let testRoleCalls = 0
    let implRoleCalls = 0

    const mockAgent = {
      id: 'gemini-cli',
      displayName: 'Mock Gemini CLI',
      discover: async () => ({
        id: 'gemini-cli',
        displayName: 'Mock Gemini CLI',
        installed: true,
        executablePath: '/usr/bin/gemini',
        version: '0.12.0',
        minSupportedVersion: '0.1.0',
        versionSupported: true,
        authReady: true,
        authMethod: 'google-oauth-individual' as const,
        authSummary: 'Mock OAuth',
        freeTierSafeguardPassed: true,
        billingSafeguardNote: 'Safe',
        capabilities: {
          headlessJson: true,
          streamingJson: true,
          supportsTurnLimit: true,
          supportsReadOnlyPlan: true,
          supportsSandboxFlag: true,
          supportsToolAllowlist: true,
          supportsExtensionAllowlist: true,
          internalModelRequestsEnforceable: false,
        },
        issues: [],
      }),
      execute: async (req: {
        readonly role: 'test_authoring' | 'reference_implementation' | 'diagnostic_readonly'
        readonly workingDir: string
      }) => {
        seenRoles.push({ role: req.role, workingDir: req.workingDir })
        if (req.role === 'test_authoring') {
          testRoleCalls += 1
          await mkFsDir(join(req.workingDir, 'src'), { recursive: true })
          await writeFsFile(
            join(req.workingDir, 'src', 'slug.test.ts'),
            `import { expect, test } from "vitest";\nimport { ${testRoleCalls === 1 ? 'VERSION' : 'trimLines'} } from "./index";\ntest("trimLines v${testRoleCalls}", () => { expect(${testRoleCalls === 1 ? 'VERSION' : 'trimLines'}).toBeDefined(); });\n`,
            'utf8',
          )
        } else {
          implRoleCalls += 1
          await writeFsFile(
            join(req.workingDir, 'src', 'index.ts'),
            'export const VERSION = "1.0.0";\nexport const trimLines = (s: string) => s.trim();\n',
            'utf8',
          )
        }
        return {
          agentId: 'gemini-cli',
          version: '0.12.0',
          sessionId: `mock-sess-${testRoleCalls}-${implRoleCalls}`,
          reportedModels: ['gemini-3.5-flash-lite'],
          status: 'succeeded' as const,
          summaryText: 'Done.',
          toolEvents: [],
          changedFiles: [],
          durationMs: 10,
          exitCode: 0,
          usage: { modelIds: ['gemini-3.5-flash-lite'], pricingStatus: 'not_reported' as const },
        }
      },
    }

    const directProvider: IntelligenceProvider = {
      id: 'gemini',
      displayName: 'Mock Direct Gemini',
      isConfigured: () => true,
      recommendedModel: () => 'gemini-3.5-flash-lite',
      complete: async <T>(req: CompletionRequest<T>): Promise<CompletionResponse<T>> => {
        const payload = buildPayload(req.role)
        return {
          content: JSON.stringify(payload),
          parsed: req.responseSchema?.validate ? req.responseSchema.validate(payload) : (payload as T),
          model: 'gemini-3.5-flash-lite',
          providerId: 'gemini',
          finishReason: 'stop',
          attempts: 1,
          durationMs: 1,
        }
      },
    }
    let oracleAttempts = 0
    const mockValidator = {
      lint: async () => [],
      runBothChecks: async () => {
        oracleAttempts += 1
        if (oracleAttempts === 1) {
          return [
            makeMockValidation('nop', true, 0),
            {
              ...makeMockValidation('oracle', false, 0),
              verifierStdout:
                'VERIFIER_SUMMARY regPassed=1/1 regOk=true featPassed=0/1 reward=0\n[feature failures]\nTypeError: __vite_ssr_import_1__.number is not a function',
            },
          ] as const
        }
        return [makeMockValidation('nop', true, 0), makeMockValidation('oracle', true, 1)] as const
      },
    } as unknown as HarborValidator

    const factory = new TaskFactory({
      provider: directProvider,
      agentAdapter: mockAgent,
      harborValidator: mockValidator,
    })

    const res = await factory.run({
      repositoryPath: repoDir,
      baseCommit: commit,
      sourceRepo: 'ownward/agent-lib',
      taskCount: 1,
      outputDir: outDir,
      providerId: 'gemini',
      executionBackend: 'agent',
      agentId: 'gemini-cli',
      authorizeAgentSessions: 4,
      authorizationReason: 'Unit test agent orchestration',
      mode: 'balanced',
      budget: { maxRequests: 5 },
    })

    expect(res.validatedCount).toBe(1)
    expect(seenRoles.map((r) => r.role)).toEqual([
      'test_authoring',
      'reference_implementation',
      'test_authoring',
    ])
    // Separate isolated disposable directories for each role invocation
    expect(new Set(seenRoles.map((r) => r.workingDir)).size).toBe(3)
    expect(res.tasks[0]?.provenance?.executionBackend).toBe('agent')
    expect(res.tasks[0]?.provenance?.verifierChangeReasons?.[0]).toContain('verifier_defect')
  })
})
