import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type {
  HarborDoctorSummary,
  ProjectAssessmentReport,
  VerificationReportBundle,
  VerificationTaskSummary,
} from '../../shared/ipc/bridge'

const execFileAsync = promisify(execFile)

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.local',
  'dist',
  'out',
  'build',
  '.venv',
  '__pycache__',
  '.next',
])

async function walkProjectFiles(
  rootDir: string,
  relPrefix = '',
  maxFiles = 2000,
): Promise<{ sourceFiles: string[]; testFiles: string[] }> {
  const sourceFiles: string[] = []
  const testFiles: string[] = []

  async function walk(currentDir: string, rel: string): Promise<void> {
    if (sourceFiles.length + testFiles.length >= maxFiles) return
    const entries = await readdir(currentDir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (sourceFiles.length + testFiles.length >= maxFiles) break
      if (entry.isSymbolicLink() || IGNORED_DIRS.has(entry.name)) continue
      const nextRel = rel ? `${rel}/${entry.name}` : entry.name
      const fullPath = join(currentDir, entry.name)
      if (entry.isDirectory()) {
        await walk(fullPath, nextRel)
      } else if (entry.isFile()) {
        if (/\.(test|spec)\.(ts|tsx|js|jsx|mjs|cjs)$|_test\.py$/i.test(entry.name)) {
          testFiles.push(nextRel)
        } else if (/\.(ts|tsx|js|jsx|py|go|rs)$/i.test(entry.name)) {
          sourceFiles.push(nextRel)
        }
      }
    }
  }

  await walk(rootDir, relPrefix)
  return { sourceFiles, testFiles }
}

export async function inspectLocalProject(params: {
  readonly projectPath: string
  readonly voiceTranscript?: string
}): Promise<ProjectAssessmentReport> {
  const absPath = resolve(params.projectPath)
  const st = await stat(absPath).catch(() => null)
  if (!st || !st.isDirectory()) {
    throw new Error(`Project directory does not exist: ${params.projectPath}`)
  }

  let projectName = basename(absPath)
  let language = 'Unknown'
  let packageManager: string | undefined
  let testRunner: string | undefined

  const pkgPath = join(absPath, 'package.json')
  if (existsSync(pkgPath)) {
    language = 'TypeScript / JavaScript'
    const pkgRaw = await readFile(pkgPath, 'utf8').catch(() => '{}')
    const pkg = JSON.parse(pkgRaw) as {
      name?: string
      packageManager?: string
      scripts?: Record<string, string>
      devDependencies?: Record<string, string>
      dependencies?: Record<string, string>
    }
    if (pkg.name) projectName = pkg.name
    if (pkg.packageManager) {
      packageManager = pkg.packageManager.split('@')[0]
    } else if (existsSync(join(absPath, 'pnpm-lock.yaml'))) {
      packageManager = 'pnpm'
    } else if (existsSync(join(absPath, 'package-lock.json'))) {
      packageManager = 'npm'
    }
    const deps = { ...pkg.dependencies, ...pkg.devDependencies }
    if (deps['vitest'] || pkg.scripts?.['test']?.includes('vitest')) {
      testRunner = 'vitest'
    } else if (deps['jest'] || pkg.scripts?.['test']?.includes('jest')) {
      testRunner = 'jest'
    }
  } else if (existsSync(join(absPath, 'pyproject.toml'))) {
    language = 'Python'
    packageManager = 'pip / uv'
    testRunner = 'pytest'
  }

  const commitOut = await execFileAsync('git', ['-C', absPath, 'rev-parse', 'HEAD'], {
    timeout: 5_000,
  })
    .then((r) => r.stdout.trim())
    .catch(() => undefined)

  const { sourceFiles, testFiles } = await walkProjectFiles(absPath)
  const topModules = [
    ...new Set(
      sourceFiles
        .map((f) => f.split('/').slice(0, 2).join('/'))
        .filter((m) => m.length > 0),
    ),
  ].slice(0, 12)

  const verifiedAreas: string[] = []
  const unverifiedOrMissing: string[] = []
  const blockers: string[] = []

  if (testFiles.length > 0) {
    verifiedAreas.push(`Detected ${testFiles.length} existing automated test file(s).`)
  } else {
    unverifiedOrMissing.push('No automated test files were detected in the repository.')
    blockers.push('Add baseline automated tests before trusting agent-generated changes.')
  }

  if (commitOut) {
    verifiedAreas.push(`Git baseline tracked at ${commitOut.slice(0, 10)}.`)
  } else {
    unverifiedOrMissing.push('Repository is not initialized as a Git commit baseline.')
    blockers.push('Initialize Git commits so isolated verification diffs can be audited.')
  }

  if (!existsSync(join(absPath, '.github', 'workflows')) && !existsSync(join(absPath, 'Dockerfile'))) {
    unverifiedOrMissing.push('No CI workflow or container packaging specification found.')
    blockers.push('Verify production build & runtime dependencies in an isolated container.')
  }

  const readinessStatus = blockers.length === 0 ? 'ready_for_review' : 'needs_verification'
  const readinessSummary =
    blockers.length === 0
      ? 'Baseline repository structure and automated test tooling are present; run Harbor task validation to verify new features independently.'
      : `Found ${blockers.length} verification gap(s) to address before production deployment.`

  return {
    projectPath: absPath,
    projectName,
    language,
    ...(packageManager !== undefined ? { packageManager } : {}),
    ...(testRunner !== undefined ? { testRunner } : {}),
    ...(commitOut !== undefined ? { actualCommit: commitOut } : {}),
    sourceFileCount: sourceFiles.length,
    testFileCount: testFiles.length,
    discoveredModules: topModules,
    verifiedAreas,
    unverifiedOrMissing,
    deploymentReadiness: {
      status: readinessStatus,
      summary: readinessSummary,
      blockers,
    },
    ...(params.voiceTranscript && params.voiceTranscript.trim().length > 0
      ? {
          voiceBrief: {
            transcript: params.voiceTranscript.trim(),
            recordedAt: new Date().toISOString(),
          },
        }
      : {}),
  }
}

async function readJsonSafe<T>(filePath: string): Promise<T | undefined> {
  try {
    const raw = await readFile(filePath, 'utf8')
    return JSON.parse(raw) as T
  } catch {
    return undefined
  }
}

export async function loadVerificationReportBundle(
  outputDir: string,
): Promise<VerificationReportBundle> {
  const absDir = resolve(outputDir)
  const st = await stat(absDir).catch(() => null)
  if (!st || !st.isDirectory()) {
    throw new Error(`Verification output directory does not exist: ${outputDir}`)
  }

  interface EvidenceTaskRecord {
    readonly slug: string
    readonly title: string
    readonly category: string
    readonly validated: boolean
    readonly acceptanceStatus: 'accepted' | 'rejected' | 'pending'
    readonly outcomeClassification?: string
    readonly packagePath?: string
    readonly harborSummary?: {
      readonly nopReward?: number
      readonly oracleReward?: number
      readonly regressionPassed?: number
      readonly regressionTotal?: number
      readonly featurePassed?: number
      readonly featureTotal?: number
    }
  }

  const evidence = await readJsonSafe<{
    runId?: string
    sourceRepo?: string
    baseCommit?: string
    generatedAt?: string
    tasks?: EvidenceTaskRecord[]
    rejectedTasks?: EvidenceTaskRecord[]
  }>(join(absDir, 'factory-evidence.json'))

  const tasks: VerificationTaskSummary[] = []

  if (evidence && (Array.isArray(evidence.tasks) || Array.isArray(evidence.rejectedTasks))) {
    const combined = [...(evidence.tasks ?? []), ...(evidence.rejectedTasks ?? [])]
    for (const item of combined) {
      const pkgDir = item.packagePath ?? join(absDir, item.slug)
      const instruction = await readFile(join(pkgDir, 'instruction.md'), 'utf8').catch(() => '')
      const hs = item.harborSummary
      const summary = item.validated
        ? `Passed independent Harbor validation (nop=${hs?.nopReward ?? 0}, oracle=${hs?.oracleReward ?? 1}).`
        : `Rejected (${item.outcomeClassification ?? item.acceptanceStatus}): failed independent verification.`

      tasks.push({
        slug: item.slug,
        title: item.title,
        category: item.category,
        validated: item.validated,
        acceptanceStatus: item.acceptanceStatus,
        ...(item.outcomeClassification !== undefined
          ? { outcomeClassification: item.outcomeClassification }
          : {}),
        ...(hs?.nopReward !== undefined ? { nopReward: hs.nopReward } : {}),
        ...(hs?.oracleReward !== undefined ? { oracleReward: hs.oracleReward } : {}),
        ...(hs?.regressionPassed !== undefined ? { regressionPassed: hs.regressionPassed } : {}),
        ...(hs?.regressionTotal !== undefined ? { regressionTotal: hs.regressionTotal } : {}),
        ...(hs?.featurePassed !== undefined ? { featurePassed: hs.featurePassed } : {}),
        ...(hs?.featureTotal !== undefined ? { featureTotal: hs.featureTotal } : {}),
        summary,
        packagePath: pkgDir,
        instructionPreview: instruction.slice(0, 600),
      })
    }
  } else {
    // Fallback: scan subdirectories containing task.toml
    const entries = await readdir(absDir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const pkgDir = join(absDir, entry.name)
      if (!existsSync(join(pkgDir, 'task.toml'))) continue
      const instruction = await readFile(join(pkgDir, 'instruction.md'), 'utf8').catch(() => '')
      tasks.push({
        slug: entry.name,
        title: entry.name,
        category: 'task',
        validated: false,
        acceptanceStatus: 'pending',
        summary: 'Harbor task package present; run Harbor validation to generate reward evidence.',
        packagePath: pkgDir,
        instructionPreview: instruction.slice(0, 600),
      })
    }
  }

  return {
    outputDir: absDir,
    ...(evidence?.runId !== undefined ? { runId: evidence.runId } : {}),
    ...(evidence?.sourceRepo !== undefined ? { sourceRepo: evidence.sourceRepo } : {}),
    ...(evidence?.baseCommit !== undefined ? { baseCommit: evidence.baseCommit } : {}),
    ...(evidence?.generatedAt !== undefined ? { generatedAt: evidence.generatedAt } : {}),
    acceptedCount: tasks.filter((t) => t.validated).length,
    rejectedCount: tasks.filter((t) => !t.validated).length,
    tasks,
  }
}

export async function runHarborDoctorSummary(): Promise<HarborDoctorSummary> {
  const errors: string[] = []
  const localHarbor = join(process.cwd(), '.local', 'venv', 'harbor', 'Scripts', 'harbor.exe')
  const harborBin = existsSync(localHarbor) ? localHarbor : 'harbor'

  let harborVersion: string | undefined
  try {
    const { stdout } = await execFileAsync(harborBin, ['--version'], { timeout: 10_000 })
    harborVersion = stdout.trim().replace(/^harbor\s+/i, '')
  } catch (err) {
    errors.push(`Harbor CLI unavailable: ${err instanceof Error ? err.message : String(err)}`)
  }

  let dockerAvailable = false
  let dockerServerVersion: string | undefined
  try {
    const { stdout } = await execFileAsync('docker', ['version', '--format', '{{.Server.Version}}'], {
      timeout: 10_000,
    })
    dockerAvailable = true
    dockerServerVersion = stdout.trim()
  } catch (err) {
    errors.push(`Docker Engine unavailable: ${err instanceof Error ? err.message : String(err)}`)
  }

  return {
    ...(harborVersion !== undefined ? { harborBin, harborVersion } : {}),
    dockerAvailable,
    ...(dockerServerVersion !== undefined ? { dockerServerVersion } : {}),
    errors,
  }
}
