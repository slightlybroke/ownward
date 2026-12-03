import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CompletionRequest, IntelligenceProvider } from '@ownward/core'
import { runCli } from './cli'

const tempDirs: string[] = []
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

function captureCli() {
  let stdout = ''
  let stderr = ''
  return {
    io: {
      stdout: (s: string) => {
        stdout += s
      },
      stderr: (s: string) => {
        stderr += s
      },
    },
    getStdout: () => stdout,
    getStderr: () => stderr,
  }
}

describe('Ownward CLI', () => {
  it('prints help and returns exit code 0', async () => {
    const cap = captureCli()
    const code = await runCli(['--help'], cap.io)
    expect(code).toBe(0)
    expect(cap.getStdout()).toContain('Ownward CLI')
    expect(cap.getStdout()).toContain('models list')
  })

  it('rejects unknown commands and missing required arguments with exit code 1', async () => {
    const cap1 = captureCli()
    expect(await runCli(['nonexistent-cmd'], cap1.io)).toBe(1)
    expect(cap1.getStderr()).toContain('Unknown command')

    const cap2 = captureCli()
    expect(await runCli(['harbor', 'lint'], cap2.io)).toBe(1)
    expect(cap2.getStderr()).toContain('task directory argument is required')

    const cap3 = captureCli()
    expect(await runCli(['task-factory', '--repo', '.'], cap3.io)).toBe(1)
    expect(cap3.getStderr()).toContain('--repo, --commit, and --output are required')
  })

  it('validates budget parameters, mode, and unsupported providers', async () => {
    const cap1 = captureCli()
    expect(
      await runCli(
        ['task-factory', '--repo', '.', '--commit', 'abc', '--output', 'out', '--max-requests', '0'],
        cap1.io,
        { env: { GEMINI_API_KEY: 'AIzaTest1234567890' } },
      ),
    ).toBe(1)
    expect(cap1.getStderr()).toContain('--max-requests')

    const cap2 = captureCli()
    expect(
      await runCli(
        ['task-factory', '--repo', '.', '--commit', 'abc', '--output', 'out', '--max-cost', '-2'],
        cap2.io,
        { env: { GEMINI_API_KEY: 'AIzaTest1234567890' } },
      ),
    ).toBe(1)
    expect(cap2.getStderr()).toContain('--max-cost')

    const cap3 = captureCli()
    expect(
      await runCli(
        ['task-factory', '--repo', '.', '--commit', 'abc', '--output', 'out', '--provider', 'unknown'],
        cap3.io,
        { env: { GEMINI_API_KEY: 'AIzaTest1234567890' } },
      ),
    ).toBe(1)
    expect(cap3.getStderr()).toContain('Unsupported provider')

    const cap4 = captureCli()
    expect(
      await runCli(
        ['task-factory', '--repo', '.', '--commit', 'abc', '--output', 'out', '--mode', 'turbo'],
        cap4.io,
        { env: { GEMINI_API_KEY: 'AIzaTest1234567890' } },
      ),
    ).toBe(1)
    expect(cap4.getStderr()).toContain('Invalid --mode')
  })

  it('selects credential source accurately and never exposes raw keys in output or errors', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ownward-cli-env-'))
    tempDirs.push(dir)
    const dotEnv = join(dir, '.env')
    const secret = 'AIzaSuperSensitiveCliSecret9988'
    await writeFile(dotEnv, `GEMINI_API_KEY=${secret}\n`, 'utf8')

    const capMissing = captureCli()
    expect(await runCli(['provider', 'status'], capMissing.io, { env: {} })).toBe(1)

    const capDotEnv = captureCli()
    const code = await runCli(['provider', 'status', '--load-dotenv'], capDotEnv.io, {
      env: {},
      dotEnvPath: dotEnv,
    })
    expect(code).toBe(0)
    expect(capDotEnv.getStdout()).toContain('dotenv:.local/.env')
    expect(capDotEnv.getStdout()).not.toContain(secret)

    // Verify error redaction during smoke-test if provider throws a URL containing key
    const capErr = captureCli()
    const errCode = await runCli(['provider', 'smoke-test', '--load-dotenv'], capErr.io, {
      env: {},
      dotEnvPath: dotEnv,
      providerFactory: (): IntelligenceProvider => ({
        id: 'gemini',
        displayName: 'Gemini',
        isConfigured: () => true,
        recommendedModel: () => 'gemini-4-hydrogen',
        complete: async () => {
          throw new Error(`HTTP error https://generativelanguage.googleapis.com?key=${secret}`)
        },
      }),
    })
    expect(errCode).toBe(1)
    expect(capErr.getStderr()).not.toContain(secret)
    expect(capErr.getStderr()).toContain('[REDACTED]')
  })

  it('fails fast with exit code 1 when credentials are missing for models list or smoke-test', async () => {
    const cap1 = captureCli()
    expect(await runCli(['models', 'list'], cap1.io, { env: {} })).toBe(1)
    expect(cap1.getStderr()).toContain('No Gemini credential found')

    const cap2 = captureCli()
    expect(await runCli(['provider', 'smoke-test'], cap2.io, { env: {} })).toBe(1)
    expect(cap2.getStderr()).toContain('No Gemini credential found')
  })

  it('requires --run-id when passing --resume and loads --prior-ledger cumulative accounting', async () => {
    const capNoRunId = captureCli()
    expect(
      await runCli(
        ['task-factory', '--repo', '.', '--commit', 'abc', '--output', 'out', '--resume'],
        capNoRunId.io,
        { env: { GEMINI_API_KEY: 'AIzaTest1234567890' } },
      ),
    ).toBe(1)
    expect(capNoRunId.getStderr()).toContain('--run-id is required')

    const tmp = await mkdtemp(join(tmpdir(), 'ownward-cli-ledger-'))
    tempDirs.push(tmp)
    const repoDir = join(tmp, 'repo')
    const outDir = join(tmp, 'out')
    const ledgerPath = join(tmp, 'historical-ledger.json')
    await mkdir(join(repoDir, 'src'), { recursive: true })
    await writeFile(join(repoDir, 'package.json'), JSON.stringify({ name: 'cli-ledger-lib', scripts: { test: 'vitest run' } }), 'utf8')
    await writeFile(join(repoDir, 'src', 'index.ts'), 'export const a = 1;\n', 'utf8')
    await writeFile(join(repoDir, 'src', 'index.test.ts'), 'export const t = 1;\n', 'utf8')
    const { execFile } = await import('node:child_process')
    const { promisify } = await import('node:util')
    const execAsync = promisify(execFile)
    await execAsync('git', ['init', repoDir])
    await execAsync('git', ['-C', repoDir, 'config', 'user.email', 't@t.dev'])
    await execAsync('git', ['-C', repoDir, 'config', 'user.name', 'Test'])
    await execAsync('git', ['-C', repoDir, 'add', '.'])
    await execAsync('git', ['-C', repoDir, 'commit', '-m', 'init'])
    const { stdout: sha } = await execAsync('git', ['-C', repoDir, 'rev-parse', 'HEAD'])

    await writeFile(
      ledgerPath,
      JSON.stringify({
        historicalRequestsUsed: 11,
        historicalEstimatedCostUsd: 0.271381,
        allowanceExtensionNote: 'Mock extension',
      }),
      'utf8',
    )

    const cap = captureCli()
    const code = await runCli(
      [
        'task-factory',
        '--repo',
        repoDir,
        '--commit',
        sha.trim(),
        '--output',
        outDir,
        '--count',
        '1',
        '--max-requests',
        '10',
        '--max-cost',
        '1.50',
        '--prior-ledger',
        ledgerPath,
        '--run-id',
        'cli-test-run',
        '--dry-run',
      ],
      cap.io,
      {
        env: { GEMINI_API_KEY: 'AIzaTest1234567890' },
        campaignStoreRoot: join(tmp, 'campaigns'),
        providerFactory: ({ budgetTracker }): IntelligenceProvider => ({
          id: 'gemini',
          displayName: 'Gemini',
          isConfigured: () => true,
          recommendedModel: () => 'gemini-3.8-flash',
          complete: async <T>(req: CompletionRequest<T>) => {
            budgetTracker?.assertCanAttempt('gemini')
            const payload =
              req.role === 'repository_discovery'
                ? {
                  candidates: [
                    {
                      slug: 'add-helper-c1',
                      title: 'Add helper utility c1',
                      category: 'utilities',
                      rationale: 'Provides helper utility c1 missing from baseline exports.',
                      targetFiles: ['src/index.ts'],
                      existingRelatedTestFiles: ['src/index.test.ts'],
                      absentFromBaselineConfirmation: 'Only export a exists in src/index.ts.',
                      estimatedDifficulty: 'medium',
                    },
                  ],
                }
                : req.role === 'requirements_generation'
                  ? {
                    title: 'Add helper utility c1',
                    objective: 'Provide helper utility c1 in src/index.ts cleanly.',
                    requirements: ['Export helper c1 from src/index.ts', 'Preserve existing export a'],
                    publicApiSurface: ['c1'],
                    edgeCases: ['Empty input returns safe default', 'Handles zero cleanly'],
                    nonGoals: ['Do not change a'],
                    instructionMarkdown:
                      '# Implement `c1`\n\nExport `c1(): number` from `src/index.ts` returning `2` while preserving existing export `a` and maintaining backwards compatibility.',
                  }
                  : req.role === 'test_generation'
                    ? {
                      testFiles: [
                        {
                          testFileName: 'c1.test.ts',
                          repoRelativeDestinationPath: 'src/c1.test.ts',
                          content:
                            'import { expect, test } from "vitest";\nimport { a } from "./index";\ntest("c1 ok", () => { expect(a).toBe(1); });\n',
                        },
                      ],
                      failToPassIdentifiers: ['src/c1.test.ts'],
                      passToPassTestFiles: ['src/index.test.ts'],
                      coverageNotes: 'Covers basic helper behavior and existing exports.',
                    }
                    : req.role === 'reference_implementation'
                      ? {
                        summary: 'Updated src/index.ts with c1 helper export.',
                        fileUpdates: [{ path: 'src/index.ts', action: 'modify', content: 'export const a = 1;\nexport const c1 = () => 2;\n' }],
                      }
                      : {
                        approved: true,
                        leaksSolutionDetailsToTestsOrInstruction: false,
                        contradictsRequirements: false,
                        issues: [],
                        summary: 'All artifacts are consistent.',
                      }
            budgetTracker?.recordAttempt({
              model: 'gemini-3.8-flash',
              ...(req.role !== undefined ? { role: req.role } : {}),
              outcome: 'succeeded',
              usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, estimatedCostUsd: 0.001, pricingStatus: 'known' },
            })
            return {
              content: JSON.stringify(payload),
              parsed: req.responseSchema?.validate ? req.responseSchema.validate(payload) : (payload as T),
              model: 'gemini-3.8-flash',
              providerId: 'gemini',
              finishReason: 'stop' as const,
              attempts: 1,
              durationMs: 1,
            }
          },
        }),
      },
    )
    expect(code).toBe(0)
    const parsedOut = JSON.parse(cap.getStdout()) as {
      tasks: unknown[]
      budget: { requestsUsed: number; historicalRequestsUsed: number; cumulativeRequestsUsed: number }
    }
    expect(parsedOut.tasks).toHaveLength(1)
    expect(parsedOut.budget.historicalRequestsUsed).toBe(11)
    expect(parsedOut.budget.requestsUsed).toBe(5)
    expect(parsedOut.budget.cumulativeRequestsUsed).toBe(16)
  })

  it('prevents bypassing exhausted durable campaign ledger via different run-id, output, or model without explicit extension', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'ownward-cli-bypass-'))
    tempDirs.push(tmp)
    const repoDir = join(tmp, 'repo')
    await mkdir(join(repoDir, 'src'), { recursive: true })
    await writeFile(join(repoDir, 'package.json'), JSON.stringify({ name: 'bypass-lib', scripts: { test: 'vitest run' } }), 'utf8')
    await writeFile(join(repoDir, 'src', 'index.ts'), 'export const a = 1;\n', 'utf8')
    const { execFile } = await import('node:child_process')
    const { promisify } = await import('node:util')
    const execAsync = promisify(execFile)
    await execAsync('git', ['init', repoDir])
    await execAsync('git', ['-C', repoDir, 'config', 'user.email', 't@t.dev'])
    await execAsync('git', ['-C', repoDir, 'config', 'user.name', 'Test'])
    await execAsync('git', ['-C', repoDir, 'add', '.'])
    await execAsync('git', ['-C', repoDir, 'commit', '-m', 'init'])
    const { stdout: sha } = await execAsync('git', ['-C', repoDir, 'rev-parse', 'HEAD'])
    const commit = sha.trim()

    const { DurableCampaignLedger, deriveCampaignKey, resolveDefaultCampaignDir } = await import('@ownward/core/node')
    const campaignStoreRoot = join(tmp, 'campaigns')
    const sourceRepo = 'ownward/bypass-lib'
    const campaignKey = deriveCampaignKey({ sourceRepo, baseCommit: commit })
    const campaignDir = resolveDefaultCampaignDir({ sourceRepo, baseCommit: commit, campaignStoreRoot })
    const ledger = new DurableCampaignLedger(campaignDir, { sourceRepo, baseCommit: commit, campaignKey })
    await ledger.initializeOrLoad({
      initialAuthorizedCumulativeMaxRequests: 32,
      initialAuthorizedCumulativeMaxCostUsd: 2.50,
      historicalBaselineRequestsUsed: 33,
      historicalBaselineEstimatedCostUsd: 0.788,
    })

    let outboundCalls = 0
    const cap = captureCli()
    const blockedCode = await runCli(
      [
        'task-factory',
        '--repo',
        repoDir,
        '--source-repo',
        sourceRepo,
        '--commit',
        commit,
        '--output',
        join(tmp, 'new-output-dir'),
        '--count',
        '1',
        '--max-requests',
        '100',
        '--run-id',
        'bypass-run-id',
        '--model',
        'gemini-3.5-flash-lite',
        '--dry-run',
      ],
      cap.io,
      {
        env: { GEMINI_API_KEY: 'AIzaTest1234567890' },
        campaignStoreRoot,
        providerFactory: ({ budgetTracker }): IntelligenceProvider => ({
          id: 'gemini',
          displayName: 'Gemini',
          isConfigured: () => true,
          recommendedModel: () => 'gemini-3.5-flash-lite',
          complete: async <T>(req: CompletionRequest<T>) => {
            await budgetTracker?.reserveAttempt('gemini', undefined, {
              model: req.model ?? 'gemini-3.5-flash-lite',
              ...(req.role !== undefined ? { role: req.role } : {}),
            })
            outboundCalls += 1
            throw new Error('Should never dispatch when exhausted')
          },
        }),
      },
    )

    expect(outboundCalls).toBe(0)
    expect(blockedCode).toBe(1)
    const outJson = JSON.parse(cap.getStdout()) as { status: string; pauseReason?: string }
    expect(outJson.status).toBe('paused_budget_exhausted')

    // Attempting to bypass via --campaign-dir must also be refused with 0 outbound calls
    const altCap = captureCli()
    const altCode = await runCli(
      [
        'task-factory',
        '--repo',
        repoDir,
        '--source-repo',
        sourceRepo,
        '--commit',
        commit,
        '--output',
        join(tmp, 'alt-out'),
        '--campaign-dir',
        join(tmp, 'alt-campaign-bypass'),
        '--max-requests',
        '10',
        '--run-id',
        'alt-dir-run',
        '--dry-run',
      ],
      altCap.io,
      {
        env: { GEMINI_API_KEY: 'AIzaTest1234567890' },
        campaignStoreRoot,
      },
    )
    expect(altCode).toBe(1)
    expect(altCap.getStderr()).toContain('Refusing --campaign-dir')

    // Repeated runs with --max-cost ceiling do not incrementally inflate authorizedCumulativeMaxCostUsd
    const initialLedger = JSON.parse(await readFile(ledger.ledgerPath, 'utf8')) as {
      authorizedCumulativeMaxCostUsd?: number
    }
    const baselineCostCeiling = initialLedger.authorizedCumulativeMaxCostUsd ?? 2.50

    for (let i = 0; i < 3; i++) {
      const resumeCap = captureCli()
      await runCli(
        [
          'task-factory',
          '--repo',
          repoDir,
          '--source-repo',
          sourceRepo,
          '--commit',
          commit,
          '--output',
          join(tmp, 'new-output-dir'),
          '--count',
          '1',
          '--max-requests',
          '1',
          '--max-cost',
          '2.50',
          '--run-id',
          'bypass-run-id',
          '--resume',
          '--dry-run',
        ],
        resumeCap.io,
        {
          env: { GEMINI_API_KEY: 'AIzaTest1234567890' },
          campaignStoreRoot,
        },
      )
    }

    const afterResumes = JSON.parse(await readFile(ledger.ledgerPath, 'utf8')) as {
      authorizedCumulativeMaxCostUsd?: number
    }
    expect(afterResumes.authorizedCumulativeMaxCostUsd).toBe(baselineCostCeiling)
  })

  it('discovers agents, verifies readiness, and fails closed on agents run until explicitly authorized', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'ownward-cli-agents-'))
    tempDirs.push(tmp)
    const repoDir = join(tmp, 'repo')
    await mkdir(join(repoDir, 'src'), { recursive: true })
    await writeFile(join(repoDir, 'package.json'), JSON.stringify({ name: 'ag-cli-lib' }), 'utf8')
    await writeFile(join(repoDir, 'src', 'index.ts'), 'export const a = 1;\n', 'utf8')
    const { execFile } = await import('node:child_process')
    const { promisify } = await import('node:util')
    const execAsync = promisify(execFile)
    await execAsync('git', ['init', repoDir])
    await execAsync('git', ['-C', repoDir, 'config', 'user.email', 't@t.dev'])
    await execAsync('git', ['-C', repoDir, 'config', 'user.name', 'Test'])
    await execAsync('git', ['-C', repoDir, 'add', '.'])
    await execAsync('git', ['-C', repoDir, 'commit', '-m', 'init'])
    const { stdout: sha } = await execAsync('git', ['-C', repoDir, 'rev-parse', 'HEAD'])
    const commit = sha.trim()

    const { CodingAgentRegistry } = await import('@ownward/agents')
    const { writeFile: wf, mkdir: mdf } = await import('node:fs/promises')
    const registry = new CodingAgentRegistry()
    registry.register({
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
        authMethod: 'google-oauth-individual',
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
      execute: async (req) => {
        await mdf(join(req.workingDir, 'src'), { recursive: true })
        await wf(join(req.workingDir, 'src', 'clamp.ts'), 'export const clamp = (v: number) => v;\n', 'utf8')
        return {
          agentId: 'gemini-cli',
          version: '0.12.0',
          sessionId: 'cli-mock-sess',
          reportedModels: ['gemini-3.5-flash-lite'],
          status: 'succeeded',
          summaryText: 'Created clamp.ts',
          toolEvents: [],
          changedFiles: ['src/clamp.ts'],
          durationMs: 12,
          exitCode: 0,
          usage: { modelIds: ['gemini-3.5-flash-lite'], reportedModelRequests: 2, pricingStatus: 'not_reported' },
        }
      },
    })

    const listCap = captureCli()
    expect(await runCli(['agents', 'list'], listCap.io, { agentRegistry: registry })).toBe(0)
    expect(listCap.getStdout()).toContain('gemini-cli')

    const checkCap = captureCli()
    expect(await runCli(['agents', 'check', '--agent', 'gemini-cli'], checkCap.io, { agentRegistry: registry })).toBe(0)
    expect(checkCap.getStdout()).toContain('"authReady": true')

    // Fails closed without --authorize-agent-sessions
    const unauthCap = captureCli()
    expect(
      await runCli(
        ['agents', 'run', '--agent', 'gemini-cli', '--repo', repoDir, '--commit', commit, '--role', 'reference_implementation', '--prompt', 'implement clamp'],
        unauthCap.io,
        { agentRegistry: registry, campaignStoreRoot: join(tmp, 'campaigns') },
      ),
    ).toBe(1)
    expect(unauthCap.getStderr()).toContain('session budget exhausted')

    // Succeeds once explicitly authorized, capturing verified git diff cleanly
    const authCap = captureCli()
    expect(
      await runCli(
        [
          'agents',
          'run',
          '--agent',
          'gemini-cli',
          '--repo',
          repoDir,
          '--commit',
          commit,
          '--role',
          'reference_implementation',
          '--prompt',
          'implement clamp',
          '--authorize-agent-sessions',
          '1',
          '--authorization-reason',
          'CLI test session',
        ],
        authCap.io,
        { agentRegistry: registry, campaignStoreRoot: join(tmp, 'campaigns') },
      ),
    ).toBe(0)
    const parsedRun = JSON.parse(authCap.getStdout()) as {
      capturedChanges: { valid: boolean; createdFiles: string[]; patch: string }
    }
    expect(parsedRun.capturedChanges.valid).toBe(true)
    expect(parsedRun.capturedChanges.createdFiles).toEqual(['src/clamp.ts'])
    expect(parsedRun.capturedChanges.patch).toContain('export const clamp')
  })
})
