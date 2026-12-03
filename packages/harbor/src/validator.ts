import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type {
  HarborEnvironmentDiagnostics,
  HarborLintFinding,
  HarborRunMode,
  HarborValidationReport,
  HarborValidationResult,
  HarborValidationStatus,
} from './types'

const execFileAsync = promisify(execFile)

export interface HarborValidatorOptions {
  readonly harborBin?: string
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
}

interface RawTrialResult {
  readonly task_name?: string
  readonly trial_name?: string
  readonly verifier_result?: {
    readonly rewards?: Record<string, number> | null
  } | null
  readonly exception_info?: {
    readonly exception_type?: string
    readonly exception_message?: string
  } | null
}

/** Redacts potential API keys or bearer tokens from logs before persisting or returning. */
export function redactSecrets(text: string): string {
  return text
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED]')
    .replace(/\b(sk-[A-Za-z0-9_-]{12,})\b/g, '[REDACTED_KEY]')
    .replace(/\b(AIza[A-Za-z0-9_-]{16,})\b/g, '[REDACTED_KEY]')
    .replace(/((?:API_KEY|SECRET|TOKEN|PASSWORD)\s*[=:]\s*)[^\s"']+/gi, '$1[REDACTED]')
}

/** Resolves the Harbor executable: explicit override -> local repo venv -> PATH. */
export function resolveHarborBinary(explicit?: string): string {
  if (explicit) return explicit
  if (process.env['OWNWARD_HARBOR_BIN']) return process.env['OWNWARD_HARBOR_BIN']

  const candidates = [
    resolve(process.cwd(), '.local/venv/harbor/Scripts/harbor.exe'),
    resolve(process.cwd(), '.local/venv/harbor/bin/harbor'),
    resolve(process.cwd(), '../../.local/venv/harbor/Scripts/harbor.exe'),
    resolve(process.cwd(), '../../.local/venv/harbor/bin/harbor'),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return 'harbor'
}

/**
 * Extracts structured Vitest/verifier failure diagnostics from `verifier/feature.json`
 * and `verifier/regression.json` so downstream classification sees exact stack traces.
 */
export async function extractVerifierFailureDetails(trialDir: string): Promise<string | undefined> {
  const sections: string[] = []
  for (const label of ['regression', 'feature'] as const) {
    const filePath = join(trialDir, 'verifier', `${label}.json`)
    if (!existsSync(filePath)) continue
    try {
      const report = JSON.parse(await readFile(filePath, 'utf8')) as {
        testResults?: ReadonlyArray<{
          name?: string
          message?: string
          assertionResults?: ReadonlyArray<{
            fullName?: string
            status?: string
            failureMessages?: readonly string[]
          }>
        }>
      }
      const failures: string[] = []
      for (const suite of report.testResults ?? []) {
        if (suite.message && suite.message.trim()) {
          failures.push(`${suite.name ?? label}: ${suite.message.trim().slice(0, 600)}`)
        }
        for (const t of suite.assertionResults ?? []) {
          if (t.status === 'failed' && t.failureMessages && t.failureMessages.length > 0) {
            failures.push(
              `${t.fullName ?? 'test'}: ${t.failureMessages.join('\n').slice(0, 700)}`,
            )
          }
        }
      }
      if (failures.length > 0) {
        sections.push(`[${label} failures]\n${failures.slice(0, 4).join('\n---\n')}`)
      }
    } catch {
      // ignore malformed verifier json
    }
  }
  return sections.length > 0 ? redactSecrets(sections.join('\n\n').slice(0, 2_500)) : undefined
}

/**
 * HarborValidator
 *
 * Executes Harbor 0.25.x CLI commands (`lint`, `run`) using safe argument
 * arrays and reads structured Harbor trial artifacts (`result.json`,
 * `verifier/reward.txt`, `verifier/test-stdout.txt`).
 */
export class HarborValidator {
  private readonly harborBin: string

  constructor(
    private readonly outputBaseDir: string,
    harborBin?: string,
  ) {
    this.harborBin = resolveHarborBinary(harborBin)
  }

  async diagnoseEnvironment(): Promise<HarborEnvironmentDiagnostics> {
    const errors: string[] = []
    let harborVersion: string | null = null
    let dockerAvailable = false
    let dockerOsType: string | null = null
    let dockerServerVersion: string | null = null

    try {
      const { stdout } = await execFileAsync(this.harborBin, ['--version'], {
        timeout: 15_000,
      })
      harborVersion = stdout.trim()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      errors.push(`Harbor CLI unavailable (${this.harborBin}): ${msg}`)
    }

    try {
      const { stdout } = await execFileAsync(
        'docker',
        ['info', '--format', '{{.OSType}}|{{.ServerVersion}}'],
        { timeout: 15_000 },
      )
      const [osType, serverVersion] = stdout.trim().split('|')
      dockerAvailable = true
      dockerOsType = osType ?? null
      dockerServerVersion = serverVersion ?? null
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      errors.push(`Docker daemon unavailable: ${msg}`)
    }

    return {
      harborBin: this.harborBin,
      harborVersion,
      dockerAvailable,
      dockerOsType,
      dockerServerVersion,
      errors,
    }
  }

  async lint(taskDir: string): Promise<readonly HarborLintFinding[]> {
    const absTaskDir = resolve(taskDir)
    let stdout = ''
    try {
      const res = await execFileAsync(
        this.harborBin,
        ['lint', '--ignore', 'shared-verifier', '--json', absTaskDir],
        {
          timeout: 30_000,
          maxBuffer: 5 * 1024 * 1024,
        },
      )
      stdout = res.stdout
    } catch (err) {
      const execErr = err as { stdout?: string; stderr?: string; message?: string }
      stdout = execErr.stdout ?? ''
      if (!stdout.trim().startsWith('[')) {
        return [
          {
            rule: 'infrastructure-failure',
            path: absTaskDir,
            message: redactSecrets(execErr.stderr ?? execErr.message ?? 'harbor lint failed'),
          },
        ]
      }
    }

    try {
      const parsed = JSON.parse(stdout) as unknown
      if (Array.isArray(parsed)) {
        return parsed as HarborLintFinding[]
      }
    } catch {
      // fall through
    }
    return []
  }

  async validate(
    taskDir: string,
    mode: HarborRunMode,
    options: HarborValidatorOptions = {},
  ): Promise<HarborValidationResult> {
    const absTaskDir = resolve(taskDir)
    const taskSlug = basename(absTaskDir)
    const runId = `${taskSlug}-${mode}-${Date.now()}`
    const outDir = resolve(this.outputBaseDir, runId)
    await mkdir(outDir, { recursive: true })

    const start = Date.now()
    const timeoutMs = options.timeoutMs ?? 600_000

    // Pre-check metadata with harbor lint
    const lintFindings = await this.lint(absTaskDir)
    if (lintFindings.length > 0) {
      return {
        mode,
        taskSlug,
        status: 'invalid_task_metadata',
        reward: null,
        passed: false,
        exitCode: null,
        durationMs: Date.now() - start,
        failureCause: 'invalid_task_metadata',
        exceptionMessage: lintFindings.map((f) => `[${f.rule}] ${f.message}`).join('; '),
        outputDir: outDir,
        stdout: '',
        stderr: '',
        ranAt: new Date().toISOString(),
      }
    }

    const args = [
      'run',
      '-p',
      absTaskDir,
      '-a',
      mode,
      '-k',
      '1',
      '-o',
      outDir,
      '--no-delete',
      '-y',
    ]

    let stdout = ''
    let stderr = ''
    let exitCode: number | null = null
    let timedOut = false

    try {
      const execOpts: {
        timeout: number
        maxBuffer: number
        signal?: AbortSignal
      } = {
        timeout: timeoutMs,
        maxBuffer: 20 * 1024 * 1024,
      }
      if (options.signal) {
        execOpts.signal = options.signal
      }
      const res = await execFileAsync(this.harborBin, args, execOpts)
      stdout = res.stdout
      stderr = res.stderr
      exitCode = 0
    } catch (err) {
      const execErr = err as NodeJS.ErrnoException & {
        stdout?: string
        stderr?: string
        code?: number | string
        killed?: boolean
        signal?: string
      }
      stdout = execErr.stdout ?? ''
      stderr = execErr.stderr ?? ''
      exitCode = typeof execErr.code === 'number' ? execErr.code : null
      if (execErr.killed === true || execErr.signal === 'SIGTERM') {
        timedOut = true
      }
    }

    const durationMs = Date.now() - start
    const redactedStdout = redactSecrets(stdout)
    const redactedStderr = redactSecrets(stderr)

    if (timedOut) {
      return {
        mode,
        taskSlug,
        status: 'timeout',
        reward: null,
        passed: false,
        exitCode,
        durationMs,
        failureCause: 'timeout',
        outputDir: outDir,
        stdout: redactedStdout,
        stderr: redactedStderr,
        ranAt: new Date().toISOString(),
      }
    }

    // Locate structured Harbor trial result.json inside outDir
    const trialResultPath = await findTrialResultJson(outDir)
    if (!trialResultPath) {
      const status = classifyWithoutTrialResult(redactedStdout + '\n' + redactedStderr)
      return {
        mode,
        taskSlug,
        status,
        reward: null,
        passed: false,
        exitCode,
        durationMs,
        failureCause: status,
        outputDir: outDir,
        stdout: redactedStdout,
        stderr: redactedStderr,
        ranAt: new Date().toISOString(),
      }
    }

    const trialDir = resolve(trialResultPath, '..')
    const verifierStdoutPath = join(trialDir, 'verifier', 'test-stdout.txt')
    const rawVerifierStdout = existsSync(verifierStdoutPath)
      ? redactSecrets(await readFile(verifierStdoutPath, 'utf8'))
      : undefined
    const failureDetails = await extractVerifierFailureDetails(trialDir)
    const verifierStdout =
      failureDetails !== undefined
        ? `${rawVerifierStdout ? rawVerifierStdout + '\n' : ''}${failureDetails}`
        : rawVerifierStdout

    let parsedTrial: RawTrialResult
    try {
      parsedTrial = JSON.parse(await readFile(trialResultPath, 'utf8')) as RawTrialResult
    } catch (err) {
      return {
        mode,
        taskSlug,
        status: 'malformed_reward',
        reward: null,
        passed: false,
        exitCode,
        durationMs,
        failureCause: 'malformed_trial_result',
        exceptionMessage: err instanceof Error ? err.message : String(err),
        trialResultPath,
        outputDir: outDir,
        stdout: redactedStdout,
        stderr: redactedStderr,
        ranAt: new Date().toISOString(),
      }
    }

    const excType = parsedTrial.exception_info?.exception_type ?? null
    const excMsg = parsedTrial.exception_info?.exception_message ?? null

    if (excType !== null) {
      const status = classifyExceptionType(excType)
      return {
        mode,
        taskSlug,
        status,
        reward: null,
        passed: false,
        exitCode,
        durationMs,
        failureCause: excType,
        exceptionType: excType,
        exceptionMessage: excMsg ? redactSecrets(excMsg) : null,
        ...(verifierStdout !== undefined ? { verifierStdout } : {}),
        trialResultPath,
        outputDir: outDir,
        stdout: redactedStdout,
        stderr: redactedStderr,
        ranAt: new Date().toISOString(),
      }
    }

    const rewards = parsedTrial.verifier_result?.rewards
    if (!rewards || typeof rewards['reward'] !== 'number' || !Number.isFinite(rewards['reward'])) {
      return {
        mode,
        taskSlug,
        status: rewards ? 'malformed_reward' : 'missing_reward',
        reward: null,
        passed: false,
        exitCode,
        durationMs,
        failureCause: rewards ? 'malformed_reward' : 'missing_reward',
        ...(verifierStdout !== undefined ? { verifierStdout } : {}),
        trialResultPath,
        outputDir: outDir,
        stdout: redactedStdout,
        stderr: redactedStderr,
        ranAt: new Date().toISOString(),
      }
    }

    const reward = rewards['reward']
    const passed = isExpectedReward(mode, reward)
    let status: HarborValidationStatus
    if (passed) {
      status = 'passed'
    } else if (reward > 0 && reward < 1) {
      status = 'partial_credit'
    } else {
      status = 'failed'
    }

    return {
      mode,
      taskSlug,
      status,
      reward,
      passed,
      exitCode,
      durationMs,
      ...(verifierStdout !== undefined ? { verifierStdout } : {}),
      trialResultPath,
      outputDir: outDir,
      stdout: redactedStdout,
      stderr: redactedStderr,
      ranAt: new Date().toISOString(),
    }
  }

  async runBothChecks(
    taskDir: string,
    options: HarborValidatorOptions = {},
  ): Promise<[HarborValidationResult, HarborValidationResult]> {
    const nop = await this.validate(taskDir, 'nop', options)
    const oracle = await this.validate(taskDir, 'oracle', options)
    return [nop, oracle]
  }

  async generateReport(params: {
    readonly taskDir: string
    readonly repositoryUrl: string
    readonly baseCommit: string
    readonly nopResult: HarborValidationResult
    readonly oracleResult: HarborValidationResult
  }): Promise<HarborValidationReport> {
    const absTaskDir = resolve(params.taskDir)
    const [diag, lintFindings, artifactHashes, failToPassRaw, passToPassRaw] = await Promise.all([
      this.diagnoseEnvironment(),
      this.lint(absTaskDir),
      hashDirectoryFiles(absTaskDir),
      readFile(join(absTaskDir, 'tests', 'fail_to_pass.json'), 'utf8'),
      readFile(join(absTaskDir, 'tests', 'pass_to_pass.json'), 'utf8'),
    ])

    const patchHash =
      artifactHashes['solution/solution.patch'] ??
      artifactHashes['solution/reference.patch'] ??
      sha256('')

    return {
      taskSlug: basename(absTaskDir),
      repositoryUrl: params.repositoryUrl,
      baseCommit: params.baseCommit,
      harborVersion: diag.harborVersion,
      executionEnvironment: {
        os: `${process.platform}-${process.arch}`,
        dockerOsType: diag.dockerOsType,
        dockerServerVersion: diag.dockerServerVersion,
      },
      artifactHashes,
      patchHash,
      testIdentifiers: {
        failToPass: JSON.parse(failToPassRaw) as string[],
        passToPass: JSON.parse(passToPassRaw) as string[],
      },
      lintFindings,
      nopResult: params.nopResult,
      oracleResult: params.oracleResult,
      generatedAt: new Date().toISOString(),
    }
  }
}

function isExpectedReward(mode: HarborRunMode, reward: number): boolean {
  if (mode === 'nop') return reward === 0.0
  if (mode === 'oracle') return reward === 1.0
  return false
}

function classifyWithoutTrialResult(combinedOutput: string): HarborValidationStatus {
  if (/docker build|Dockerfile|build failed/i.test(combinedOutput)) {
    return 'build_failure'
  }
  if (/docker|daemon|pipe|connect/i.test(combinedOutput)) {
    return 'infrastructure_failure'
  }
  return 'missing_artifacts'
}

function classifyExceptionType(exceptionType: string): HarborValidationStatus {
  if (/RewardFileNotFoundError/i.test(exceptionType)) return 'missing_reward'
  if (/RewardFileEmptyError|VerifierOutputParseError/i.test(exceptionType)) {
    return 'malformed_reward'
  }
  if (/Timeout/i.test(exceptionType)) return 'timeout'
  if (/EnvironmentStartError|Docker|Build/i.test(exceptionType)) return 'build_failure'
  if (/Verifier/i.test(exceptionType)) return 'test_execution_failure'
  return 'infrastructure_failure'
}

async function findTrialResultJson(outDir: string): Promise<string | null> {
  // Harbor creates <outDir>/<job_name>/<trial_name>/result.json (trial result)
  // and <outDir>/<job_name>/result.json (job summary). We want the trial result.json
  // that lives alongside verifier/ or has verifier_result.
  const files: string[] = []
  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 4) return
    const entries = await readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(full, depth + 1)
      } else if (entry.isFile() && entry.name === 'result.json') {
        files.push(full)
      }
    }
  }
  await walk(outDir, 0)

  // Prefer deepest result.json (trial level) that parses with trial_name
  const sorted = files.sort((a, b) => b.length - a.length)
  for (const candidate of sorted) {
    try {
      const parsed = JSON.parse(await readFile(candidate, 'utf8')) as RawTrialResult
      if (parsed.trial_name !== undefined) {
        return candidate
      }
    } catch {
      // continue
    }
  }
  return null
}

async function hashDirectoryFiles(rootDir: string): Promise<Record<string, string>> {
  const hashes: Record<string, string> = {}
  async function walk(dir: string, relPrefix: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true })
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(dir, entry.name)
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        await walk(full, rel)
      } else if (entry.isFile()) {
        hashes[rel] = sha256(await readFile(full))
      }
    }
  }
  await walk(rootDir, '')
  return hashes
}

function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}
