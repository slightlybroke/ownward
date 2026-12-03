import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, normalize } from 'node:path'
import { promisify } from 'node:util'
import type { RepositorySnapshot } from '../repo/repositoryIntelligence'
import { extractProposedFeatureSymbols } from './novelty'
import type { CandidateFeature, FeatureRequirements, IndependentTestsPlan } from './schemas'

const execFileAsync = promisify(execFile)

export type BaselineBehaviorStatus =
  | 'missing_behavior_confirmed'
  | 'nop_unexpected_pass'
  | 'collection_or_syntax_error'
  | 'infrastructure_error'

export interface BaselineBehaviorCheckResult {
  readonly status: BaselineBehaviorStatus
  readonly passed: boolean
  readonly totalTests: number
  readonly passedTests: number
  readonly failedTests: number
  readonly typecheckAssertionsCount?: number
  readonly duplicateExecutionsCollapsed?: number
  readonly summary: string
  readonly diagnosticExcerpt: string
}

export interface VerifierPreflightResult {
  readonly valid: boolean
  readonly errors: readonly string[]
}

function normalizeRelPath(p: string): string {
  return normalize(p).replace(/\\/g, '/').replace(/^\/+/, '')
}

async function collectModuleExports(
  repoRoot: string,
  entryRelPath: string,
  allRepoPaths: ReadonlySet<string>,
  visited = new Set<string>(),
): Promise<Set<string>> {
  const exports = new Set<string>()
  const norm = normalizeRelPath(entryRelPath)
  if (visited.has(norm) || visited.size >= 30 || !allRepoPaths.has(norm)) return exports
  visited.add(norm)

  try {
    const text = await readFile(join(repoRoot, norm), 'utf8')
    for (const m of text.matchAll(
      /\bexport\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g,
    )) {
      if (m[1]) exports.add(m[1])
    }
    for (const m of text.matchAll(/\bexport\s*\{([^}]+)\}/g)) {
      const body = m[1] ?? ''
      for (const part of body.split(',')) {
        const cleaned = part.trim()
        if (!cleaned || /^type\s+/.test(cleaned)) continue
        const asMatch = cleaned.match(/\bas\s+([A-Za-z_$][A-Za-z0-9_$]*)$/)
        const sym = asMatch ? asMatch[1] : cleaned.split(/\s+/)[0]
        if (sym) exports.add(sym)
      }
    }
    const baseDir = dirname(norm).replace(/\\/g, '/')
    for (const m of text.matchAll(/\bexport\s+\*\s+from\s+["'](\.[^"']+)["']/g)) {
      const spec = m[1]
      if (!spec) continue
      const stem = normalize(join(baseDir, spec)).replace(/\\/g, '/').replace(/\.(js|mjs|cjs)$/, '')
      for (const ext of ['.ts', '.tsx', '.js', '/index.ts']) {
        if (allRepoPaths.has(`${stem}${ext}`)) {
          const nested = await collectModuleExports(repoRoot, `${stem}${ext}`, allRepoPaths, visited)
          for (const sym of nested) exports.add(sym)
          break
        }
      }
    }
  } catch {
    // ignore unreadable module
  }
  return exports
}

/**
 * Deterministic verifier preflight before running baseline behavioral execution.
 * Catches ungrounded imports, missing test cases/assertions, and calls to
 * existing APIs that do not exist on the imported module namespace.
 */
export async function runVerifierPreflight(params: {
  readonly tests: IndependentTestsPlan
  readonly snapshot: RepositorySnapshot
  readonly candidate?: CandidateFeature
  readonly requirements?: FeatureRequirements
}): Promise<VerifierPreflightResult> {
  const { tests, snapshot } = params
  const errors: string[] = []
  if (tests.testFiles.length === 0) {
    return { valid: false, errors: ['No feature test files generated.'] }
  }

  const allRepoPaths = new Set([
    ...snapshot.sourceFiles.map((f) => f.path),
    ...snapshot.testFiles.map((f) => f.path),
  ])

  const proposedLower = new Set<string>()
  if (params.candidate) {
    const { primarySubjectTokens, candidateSymbols } = extractProposedFeatureSymbols(
      params.candidate,
      params.requirements,
    )
    for (const s of [...primarySubjectTokens, ...candidateSymbols]) {
      proposedLower.add(s.toLowerCase())
    }
  }

  for (const tf of tests.testFiles) {
    const dest = normalizeRelPath(tf.repoRelativeDestinationPath)
    if (!tf.content || tf.content.trim().length < 40) {
      errors.push(`Feature test "${tf.testFileName}" has empty or trivially short content.`)
      continue
    }
    if (!/\b(?:test|it)\s*\(|def\s+test_/m.test(tf.content)) {
      errors.push(`Feature test "${tf.testFileName}" contains no recognizable test cases.`)
    }
    if (!/\b(?:expect|assert)\b/.test(tf.content)) {
      errors.push(`Feature test "${tf.testFileName}" contains no assertions.`)
    }

    const baseDir = dirname(dest).replace(/\\/g, '/')
    for (const imp of tf.content.matchAll(
      /import\s+(?:\*\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)|\{([^}]+)\})?\s*from\s+["'](\.[^"']+)["']/g,
    )) {
      const nsAlias = imp[1]
      const namedImports = imp[2]
      const spec = imp[3]
      if (!spec) continue
      const stem = normalize(join(baseDir, spec)).replace(/\\/g, '/').replace(/\.(js|mjs|cjs)$/, '')
      const resolvedPath = ['.ts', '.tsx', '.js', '.mjs', '/index.ts', '/index.js']
        .map((ext) => `${stem}${ext}`)
        .find((cand) => allRepoPaths.has(cand))
      if (!resolvedPath) {
        errors.push(`Feature test "${tf.testFileName}" has ungrounded relative import "${spec}".`)
        continue
      }
      if (resolvedPath.endsWith('.ts')) {
        const exports = await collectModuleExports(snapshot.rootPath, resolvedPath, allRepoPaths)
        if (exports.size > 0) {
          if (nsAlias) {
            for (const callMatch of tf.content.matchAll(
              new RegExp(`\\b${nsAlias}\\.([A-Za-z_$][A-Za-z0-9_$]*)\\s*\\(`, 'g'),
            )) {
              const fnName = callMatch[1]
              if (!fnName || exports.has(fnName)) continue
              const fnLow = fnName.toLowerCase()
              const isProposed = [...proposedLower].some(
                (p) => fnLow === p || fnLow.includes(p) || p.includes(fnLow),
              )
              if (!isProposed) {
                errors.push(
                  `Feature test "${tf.testFileName}" calls "${nsAlias}.${fnName}()" on "${resolvedPath}", which does not export "${fnName}" in the baseline.`,
                )
              }
            }
          }
          if (namedImports) {
            for (const rawPart of namedImports.split(',')) {
              const part = rawPart.trim().replace(/^type\s+/, '')
              if (!part) continue
              const sym = part.split(/\s+as\s+/)[0]?.trim()
              if (!sym || exports.has(sym)) continue
              const symLow = sym.toLowerCase()
              const isProposed = [...proposedLower].some(
                (p) => symLow === p || symLow.includes(p) || p.includes(symLow),
              )
              if (!isProposed) {
                errors.push(
                  `Feature test "${tf.testFileName}" imports "${sym}" from "${resolvedPath}", which is not exported in the baseline.`,
                )
              }
            }
          }
        }
      }
    }
  }

  return { valid: errors.length === 0, errors }
}

/**
 * Resolves an existing verified Docker image containing the pinned repository baseline
 * at `/workspace` (reusing Harbor-built images when present).
 */
async function resolveBaselineDockerImage(explicitImage?: string): Promise<string | null> {
  if (explicitImage) return explicitImage
  try {
    const { stdout } = await execFileAsync(
      'docker',
      ['images', '--format', '{{.Repository}}:{{.Tag}}'],
      { timeout: 10_000 },
    )
    const images = stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
    const preferred =
      images.find((img) => /^ownward-baseline-/i.test(img)) ??
      images.find((img) => /^hb__.*:latest$/i.test(img)) ??
      images.find((img) => /^hb__/i.test(img)) ??
      images.find((img) => /__env-main:latest$/i.test(img))
    return preferred ?? null
  } catch {
    return null
  }
}

/**
 * Executes the generated feature tests inside an isolated Docker container
 * (`--network=none`, no host credentials, no Docker socket, no host repo mount)
 * BEFORE requesting a reference implementation. Confirms that:
 * 1. Tests are collected and run cleanly by the repository's test runner.
 * 2. Tests do NOT pass unexpectedly on the baseline (`nop_unexpected_pass`).
 * 3. Failures reflect genuinely missing feature behavior rather than syntax,
 *    import, or infrastructure errors.
 */
export async function runBaselineBehavioralCheck(params: {
  readonly snapshot: RepositorySnapshot
  readonly tests: IndependentTestsPlan
  readonly dockerImage?: string
  readonly timeoutMs?: number
}): Promise<BaselineBehaviorCheckResult> {
  const { snapshot, tests } = params
  const timeoutMs = params.timeoutMs ?? 90_000

  if (snapshot.testRunner !== 'vitest') {
    return {
      status: 'infrastructure_error',
      passed: false,
      totalTests: 0,
      passedTests: 0,
      failedTests: 0,
      summary: `Docker baseline behavioral runner currently supports vitest (detected: ${snapshot.testRunner}).`,
      diagnosticExcerpt: '',
    }
  }

  try {
    await execFileAsync('docker', ['info', '--format', '{{.ServerVersion}}'], { timeout: 10_000 })
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    return {
      status: 'infrastructure_error',
      passed: false,
      totalTests: 0,
      passedTests: 0,
      failedTests: 0,
      summary: 'Docker daemon is unavailable; refusing to execute untrusted generated tests on host.',
      diagnosticExcerpt: msg.slice(0, 1_000),
    }
  }

  const image = await resolveBaselineDockerImage(params.dockerImage)
  if (!image) {
    return {
      status: 'infrastructure_error',
      passed: false,
      totalTests: 0,
      passedTests: 0,
      failedTests: 0,
      summary: 'No verified baseline Docker image found; cannot run isolated baseline behavioral check.',
      diagnosticExcerpt: '',
    }
  }

  const tempRoot = await mkdtemp(join(tmpdir(), 'ownward-docker-baseline-'))
  const testsMountDir = join(tempRoot, 'tests')
  const outMountDir = join(tempRoot, 'out')
  const jsonReportPath = join(outMountDir, 'baseline-report.json')

  try {
    await mkdir(testsMountDir, { recursive: true })
    await mkdir(outMountDir, { recursive: true })

    const copyCommands: string[] = []
    const stagedPaths: string[] = []
    for (const tf of tests.testFiles) {
      const rel = normalizeRelPath(tf.repoRelativeDestinationPath)
      const localTestPath = join(testsMountDir, tf.testFileName)
      await writeFile(localTestPath, tf.content.replace(/\r\n/g, '\n'), 'utf8')
      copyCommands.push(`mkdir -p "$(dirname "/workspace/${rel}")" && cp "/ownward-tests/${tf.testFileName}" "/workspace/${rel}"`)
      stagedPaths.push(rel)
    }

    const innerCmd = [
      'cd /workspace',
      ...copyCommands,
      `${snapshot.testCommandPrefix} --typecheck.enabled=false --reporter=json --outputFile=/ownward-out/baseline-report.json ${stagedPaths.join(' ')}`,
    ].join(' && ')

    let stdout = ''
    let stderr = ''
    try {
      const res = await execFileAsync(
        'docker',
        [
          'run',
          '--rm',
          '--network=none',
          '--cpus=2',
          '--memory=4096m',
          '-v',
          `${testsMountDir}:/ownward-tests:ro`,
          '-v',
          `${outMountDir}:/ownward-out:rw`,
          image,
          'bash',
          '-lc',
          innerCmd,
        ],
        { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 },
      )
      stdout = res.stdout
      stderr = res.stderr
    } catch (err: unknown) {
      const e = err as { stdout?: string; stderr?: string; message?: string; killed?: boolean }
      stdout = e.stdout ?? ''
      stderr = e.stderr ?? e.message ?? ''
      if (e.killed) {
        return {
          status: 'infrastructure_error',
          passed: false,
          totalTests: 0,
          passedTests: 0,
          failedTests: 0,
          summary: `Docker baseline behavioral check timed out after ${timeoutMs}ms.`,
          diagnosticExcerpt: stderr.slice(-1_200),
        }
      }
    }

    const combinedOutput = `${stdout}\n${stderr}`.trim()

    let report: {
      numTotalTests?: number
      numPassedTests?: number
      numFailedTests?: number
      numFailedTestSuites?: number
      testResults?: Array<{
        name?: string
        status?: string
        message?: string
        assertionResults?: Array<{
          fullName?: string
          title?: string
          status?: string
          failureMessages?: string[]
          meta?: { typecheck?: boolean }
        }>
      }>
    } | null = null

    if (existsSync(jsonReportPath)) {
      try {
        report = JSON.parse(await readFile(jsonReportPath, 'utf8'))
      } catch {
        report = null
      }
    }

    const allAssertions = (report?.testResults ?? []).flatMap((r) => r.assertionResults ?? [])
    const typecheckAssertions = allAssertions.filter((a) => a.meta?.typecheck === true)
    const runtimeAssertions = allAssertions.filter((a) => a.meta?.typecheck !== true)
    const rawBehavioral = runtimeAssertions.length > 0 ? runtimeAssertions : allAssertions

    // Deduplicate across Vitest workspace projects (e.g. zod + compile-mode) by stable file+test identity
    const dedupedByKey = new Map<string, { passed: boolean; failed: boolean }>()
    let anonIndex = 0
    for (const suite of report?.testResults ?? []) {
      const suiteFile = (suite.name ?? '').replace(/\\/g, '/').replace(/^\/workspace\//, '')
      for (const a of suite.assertionResults ?? []) {
        if (a.meta?.typecheck === true) continue
        const testId = (a.fullName ?? a.title ?? `__anon_${anonIndex++}`).trim()
        const key = `${suiteFile}::${testId}`
        const prev = dedupedByKey.get(key) ?? { passed: false, failed: false }
        if (a.status === 'failed') prev.failed = true
        else if (a.status === 'passed') prev.passed = true
        dedupedByKey.set(key, prev)
      }
    }

    if (!report || dedupedByKey.size === 0) {
      const suiteErrors = report?.testResults?.map((r) => r.message ?? '').join('\n') ?? ''
      const excerpt = (suiteErrors || combinedOutput).slice(-1_500)
      return {
        status: 'collection_or_syntax_error',
        passed: false,
        totalTests: 0,
        passedTests: 0,
        failedTests: 0,
        typecheckAssertionsCount: typecheckAssertions.length,
        duplicateExecutionsCollapsed: 0,
        summary: 'Generated feature tests failed to collect any test cases on the isolated Docker baseline.',
        diagnosticExcerpt: excerpt,
      }
    }

    const totalTests = dedupedByKey.size
    let passedTests = 0
    let failedTests = 0
    for (const entry of dedupedByKey.values()) {
      // A test only counts as passing if no Vitest project failed it
      if (entry.failed) failedTests += 1
      else if (entry.passed) passedTests += 1
    }
    const duplicateExecutionsCollapsed = Math.max(0, rawBehavioral.length - totalTests)

    if (passedTests > 0) {
      return {
        status: 'nop_unexpected_pass',
        passed: false,
        totalTests,
        passedTests,
        failedTests,
        typecheckAssertionsCount: typecheckAssertions.length,
        duplicateExecutionsCollapsed,
        summary: `Isolated Docker baseline check had ${passedTests}/${totalTests} passing test(s); feature tests must fail cleanly on baseline.`,
        diagnosticExcerpt: combinedOutput.slice(-1_200),
      }
    }

    const failureMessages = (report.testResults ?? [])
      .flatMap((r) => [
        r.message ?? '',
        ...(r.assertionResults ?? []).flatMap((a) => a.failureMessages ?? []),
      ])
      .join('\n')

    if (/SyntaxError:|Transform failed|Cannot find module|Failed to load url|ERR_MODULE_NOT_FOUND/i.test(failureMessages)) {
      return {
        status: 'collection_or_syntax_error',
        passed: false,
        totalTests,
        passedTests,
        failedTests,
        typecheckAssertionsCount: typecheckAssertions.length,
        duplicateExecutionsCollapsed,
        summary: 'Feature test failed due to syntax, transform, or module resolution error rather than missing behavior.',
        diagnosticExcerpt: failureMessages.slice(-1_500),
      }
    }

    return {
      status: 'missing_behavior_confirmed',
      passed: true,
      totalTests,
      passedTests,
      failedTests,
      typecheckAssertionsCount: typecheckAssertions.length,
      duplicateExecutionsCollapsed,
      summary: `Isolated Docker baseline execution confirmed missing functionality (${failedTests}/${totalTests} failed cleanly on baseline).`,
      diagnosticExcerpt: failureMessages.slice(-1_200),
    }
  } finally {
    await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined)
  }
}
