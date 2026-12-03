import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ExecutionBudgetTracker,
  type CompletionRequest,
  type CompletionResponse,
  type IntelligenceMode,
  type IntelligenceProvider,
} from '@ownward/core'
import { type HarborValidationResult, type HarborValidator } from '@ownward/harbor'
import {
  TaskFactory,
  classifyHarborValidationFailure,
  generateVerifiedPatchFromUpdates,
  inspectRepository,
  isSensitiveRepoPath,
  resolveSafeRepoFile,
} from '../index'

const execFileAsync = promisify(execFile)
const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

function makeMockValidation(
  mode: 'nop' | 'oracle',
  passed: boolean,
  reward: number,
  extra: Partial<HarborValidationResult> = {},
): HarborValidationResult {
  return {
    mode,
    taskSlug: 'add-slug-helper',
    status: passed ? 'passed' : 'failed',
    reward,
    passed,
    exitCode: 0,
    durationMs: 25,
    outputDir: '/tmp/harbor-run',
    stdout: '',
    stderr: '',
    ranAt: new Date().toISOString(),
    ...extra,
  }
}

describe('TaskFactory automated orchestration (mocked provider + validator)', () => {
  it('classifies failure types cleanly', () => {
    const nopUnexpected = classifyHarborValidationFailure({
      nopResult: makeMockValidation('nop', false, 0.5),
    })
    expect(nopUnexpected?.category).toBe('nop_unexpected_pass')
    expect(nopUnexpected?.recommendedTarget).toBe('tests')

    const regFailed = classifyHarborValidationFailure({
      nopResult: makeMockValidation('nop', true, 0),
      oracleResult: makeMockValidation('oracle', false, 0, {
        verifierStdout: 'VERIFIER_SUMMARY regOk=false featPassed=3/3 reward=0',
      }),
    })
    expect(regFailed?.category).toBe('baseline_regression')
    expect(regFailed?.recommendedTarget).toBe('solution')
  })

  it('generates verified git diff, packages Harbor task, runs bounded repair on mocked oracle failure, and exports evidence', async () => {
    const repoDir = await mkdtemp(join(tmpdir(), 'ownward-repo-'))
    const outDir = await mkdtemp(join(tmpdir(), 'ownward-out-'))
    tempDirs.push(repoDir, outDir)

    await mkdir(join(repoDir, 'src'), { recursive: true })
    await writeFile(
      join(repoDir, 'package.json'),
      JSON.stringify({
        name: 'sample-lib',
        license: 'MIT',
        packageManager: 'pnpm@10.12.1',
        scripts: { build: 'tsc', test: 'vitest run' },
        devDependencies: { vitest: '^2.0.0' },
      }),
      'utf8',
    )
    await writeFile(join(repoDir, 'src', 'index.ts'), 'export function trimText(s: string) { return s.trim(); }\n', 'utf8')
    await writeFile(join(repoDir, 'src', 'index.test.ts'), 'import { test, expect } from "vitest";\nimport { trimText } from "./index";\ntest("trim", () => expect(trimText(" a ")).toBe("a"));\n', 'utf8')

    await execFileAsync('git', ['init', repoDir])
    await execFileAsync('git', ['-C', repoDir, 'add', '.'])
    await execFileAsync(
      'git',
      ['-C', repoDir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'init'],
    )
    const { stdout: shaOut } = await execFileAsync('git', ['-C', repoDir, 'rev-parse', 'HEAD'])
    const baseCommit = shaOut.trim()

    const budget = new ExecutionBudgetTracker({ maxRequests: 15, maxEstimatedCostUsd: 2.0 })
    let oracleAttempt = 0

    const mockProvider: IntelligenceProvider = {
      id: 'gemini',
      displayName: 'Mock Gemini',
      isConfigured: () => true,
      recommendedModel: (_mode: IntelligenceMode) => 'gemini-4-hydrogen',
      complete: async <T>(req: CompletionRequest<T>): Promise<CompletionResponse<T>> => {
        budget.assertCanAttempt('gemini')
        const name = req.responseSchema?.name
        let payload: unknown

        if (name === 'CandidateDiscovery') {
          payload = {
            candidates: [
              {
                slug: 'add-slugify-helper',
                title: 'Add slugify helper function',
                category: 'string-utilities',
                rationale: 'Adds URL-safe slug conversion missing from baseline exports.',
                targetFiles: ['src/index.ts'],
                existingRelatedTestFiles: ['src/index.test.ts'],
                absentFromBaselineConfirmation: 'Only trimText exists in src/index.ts.',
                estimatedDifficulty: 'medium',
              },
            ],
          }
        } else if (name === 'FeatureRequirements') {
          payload = {
            title: 'Add slugify helper',
            objective: 'Provide a deterministic slugify helper in src/index.ts.',
            requirements: ['Export slugify(input: string): string', 'Collapse consecutive hyphens'],
            publicApiSurface: ['slugify'],
            edgeCases: ['Empty string returns empty string', 'Trims leading/trailing separators'],
            nonGoals: ['Unicode transliteration'],
            instructionMarkdown:
              '# Implement `slugify`\n\nExport `slugify(input: string): string` from `src/index.ts` that lowercases ASCII text, replaces non-alphanumerics with `-`, and trims edge hyphens.',
          }
        } else if (name === 'IndependentTests') {
          payload = {
            testFiles: [
              {
                testFileName: 'slugify.test.ts',
                repoRelativeDestinationPath: 'src/slugify.test.ts',
                content:
                  'import { expect, test } from "vitest";\nimport { slugify } from "./index";\ntest("slugify converts phrases", () => { expect(slugify("Hello World!")).toBe("hello-world"); });\n',
              },
            ],
            failToPassIdentifiers: ['src/slugify.test.ts'],
            passToPassTestFiles: ['src/index.test.ts'],
            coverageNotes: 'Covers basic phrase conversion and existing trim regression.',
          }
        } else if (name === 'ReferenceImplementation') {
          payload = {
            fileUpdates: [
              {
                path: 'src/index.ts',
                action: 'modify',
                content:
                  'export function trimText(s: string) { return s.trim(); }\nexport function slugify(s: string) { return s.toLowerCase(); }\n',
              },
            ],
            summary: 'Initial draft of slugify.',
          }
        } else if (name === 'CriticalReview') {
          payload = {
            approved: true,
            leaksSolutionDetailsToTestsOrInstruction: false,
            contradictsRequirements: false,
            issues: [],
            summary: 'Specification and tests align cleanly.',
          }
        } else if (name === 'RepairPlan') {
          payload = {
            diagnosis: 'Fix slugify normalization to replace spaces and punctuation.',
            targetArtifact: 'solution',
            fileUpdates: [
              {
                path: 'src/index.ts',
                action: 'modify',
                content:
                  'export function trimText(s: string) { return s.trim(); }\nexport function slugify(s: string) { return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""); }\n',
              },
            ],
            testFiles: [],
          }
        }

        const usage = {
          promptTokens: 200,
          completionTokens: 100,
          totalTokens: 300,
          estimatedCostUsd: 0.001,
          pricingStatus: 'known' as const,
        }
        budget.recordAttempt({
          model: 'gemini-4-hydrogen',
          ...(req.role !== undefined ? { role: req.role } : {}),
          outcome: 'succeeded',
          usage,
        })

        return {
          content: JSON.stringify(payload),
          parsed: req.responseSchema?.validate ? req.responseSchema.validate(payload) : (payload as T),
          model: 'gemini-4-hydrogen',
          providerId: 'gemini',
          finishReason: 'stop',
          attempts: 1,
          durationMs: 5,
          usage,
        }
      },
    }

    const mockValidator = {
      lint: async () => [],
      runBothChecks: async () => {
        oracleAttempt += 1
        if (oracleAttempt === 1) {
          return [
            makeMockValidation('nop', true, 0),
            makeMockValidation('oracle', false, 0, {
              verifierStdout: 'Expected "hello-world", got "hello world!"',
            }),
          ] as const
        }
        return [
          makeMockValidation('nop', true, 0),
          makeMockValidation('oracle', true, 1),
        ] as const
      },
    } as unknown as HarborValidator

    const factory = new TaskFactory({
      provider: mockProvider,
      harborValidator: mockValidator,
      budgetTracker: budget,
    })

    const result = await factory.run({
      repositoryPath: repoDir,
      baseCommit,
      sourceRepo: 'ownward/sample-lib',
      taskCount: 1,
      outputDir: outDir,
      providerId: 'gemini',
      mode: 'balanced',
    })

    expect(result.validatedCount).toBe(1)
    expect(result.tasks).toHaveLength(1)
    expect(result.tasks[0]?.repairAttempts).toBe(1)
    expect(result.budget.requestsUsed).toBe(6)
    expect(result.diversity.passed).toBe(true)

    const patchContent = await readFile(join(outDir, 'add-slugify-helper', 'solution', 'solution.patch'), 'utf8')
    expect(patchContent).toContain('+export function slugify')
    expect(patchContent).toContain('replace(/[^a-z0-9]+/g')

    // Original baseline repository must remain completely unmodified
    const { stdout: statusOut } = await execFileAsync('git', ['-C', repoDir, 'status', '--porcelain'])
    expect(statusOut.trim()).toBe('')
  })

  it('excludes sensitive files, blocks path traversal, and ignores symlinks during repository intelligence', async () => {
    const repoDir = await mkdtemp(join(tmpdir(), 'ownward-sec-repo-'))
    const outsideDir = await mkdtemp(join(tmpdir(), 'ownward-outside-'))
    tempDirs.push(repoDir, outsideDir)

    await mkdir(join(repoDir, 'src'), { recursive: true })
    await writeFile(join(repoDir, 'package.json'), JSON.stringify({ name: 'sec-repo' }), 'utf8')
    await writeFile(join(repoDir, '.env'), 'SECRET=should_never_be_read\n', 'utf8')
    await writeFile(join(repoDir, 'credentials.json'), '{"key":"secret"}\n', 'utf8')
    await writeFile(join(repoDir, 'src', 'app.ts'), 'export const app = 1;\n', 'utf8')
    await writeFile(join(outsideDir, 'leak.ts'), 'export const leak = "outside";\n', 'utf8')

    let symlinkCreated = false
    try {
      await symlink(join(outsideDir, 'leak.ts'), join(repoDir, 'src', 'escape-link.ts'))
      symlinkCreated = true
    } catch {
      // Windows without developer mode may disallow file symlinks; traversal/sensitive checks still run
    }

    const snap = await inspectRepository({ repositoryPath: repoDir })
    const allPaths = [...snap.sourceFiles, ...snap.testFiles].map((f) => f.path)
    expect(allPaths).toContain('src/app.ts')
    expect(allPaths).not.toContain('.env')
    expect(allPaths).not.toContain('credentials.json')
    if (symlinkCreated) {
      expect(allPaths).not.toContain('src/escape-link.ts')
      expect(await resolveSafeRepoFile(repoDir, 'src/escape-link.ts')).toBeNull()
    }

    expect(isSensitiveRepoPath('.env.local')).toBe(true)
    expect(isSensitiveRepoPath('config/secrets.json')).toBe(true)
    expect(isSensitiveRepoPath('certs/server.key')).toBe(true)
    expect(await resolveSafeRepoFile(repoDir, '../outside/leak.ts')).toBeNull()
    expect(await resolveSafeRepoFile(repoDir, '.env')).toBeNull()
    expect(await resolveSafeRepoFile(repoDir, 'src/app.ts')).not.toBeNull()

    // Patch generator must support surgical hunks and block verifier/sensitive paths
    const patch = await generateVerifiedPatchFromUpdates({
      repositoryPath: repoDir,
      baseCommit: 'HEAD',
      fileUpdates: [
        {
          path: 'src/app.ts',
          action: 'patch_hunks',
          hunks: [{ oldText: 'export const app = 1;', newText: 'export const app = 2;' }],
        },
      ],
    })
    expect(patch).toContain('-export const app = 1;')
    expect(patch).toContain('+export const app = 2;')

    await expect(
      generateVerifiedPatchFromUpdates({
        repositoryPath: repoDir,
        baseCommit: 'HEAD',
        fileUpdates: [{ path: 'src/app.test.ts', action: 'create', content: 'test()' }],
      }),
    ).rejects.toThrow(/cannot modify test or verifier path/i)
  })
})
