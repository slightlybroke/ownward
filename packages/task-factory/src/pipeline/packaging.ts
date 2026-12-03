import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, normalize, resolve, basename } from 'node:path'
import { promisify } from 'node:util'
import { HARBOR_SCHEMA_VERSION, type HarborTaskSpec } from '@ownward/harbor'
import { isSensitiveRepoPath, type RepositorySnapshot } from '../repo/repositoryIntelligence'
import { applyAstAnchorEdits } from './astEditor'
import type {
  CandidateFeature,
  FeatureRequirements,
  FileUpdateSchema,
  IndependentTestsPlan,
} from './schemas'
import type * as z from 'zod'

const execFileAsync = promisify(execFile)

export type FileUpdate = z.infer<typeof FileUpdateSchema>

export const DEFAULT_PINNED_NODE_IMAGE =
  'node@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530'

function ensureSafeRelPath(relPath: string): string {
  const cleaned = normalize(relPath).replace(/\\/g, '/').replace(/^\/+/, '')
  if (!cleaned || cleaned.startsWith('..') || cleaned.includes('/../')) {
    throw new Error(`Unsafe repository-relative path: "${relPath}"`)
  }
  return cleaned
}

function assertSolutionTargetAllowed(relPath: string): string {
  const safe = ensureSafeRelPath(relPath)
  if (isSensitiveRepoPath(safe)) {
    throw new Error(`Solution patch cannot target sensitive path: "${safe}"`)
  }
  if (/(\.test\.|\.spec\.|_test\.py$|\/tests\/|^tests\/|^solution\/)/i.test(safe)) {
    throw new Error(`Solution patch cannot modify test or verifier path: "${safe}"`)
  }
  if (/^(\.github\/|task\.toml$|instruction\.md$|Dockerfile$)/i.test(safe)) {
    throw new Error(`Solution patch cannot modify Harbor or workflow configuration: "${safe}"`)
  }
  return safe
}

function applySurgicalHunks(
  originalContent: string,
  hunks: readonly { readonly oldText: string; readonly newText: string }[],
  relPath: string,
): string {
  let updated = originalContent.replace(/\r\n/g, '\n')
  for (const hunk of hunks) {
    const normalizedOld = hunk.oldText.replace(/\r\n/g, '\n')
    const normalizedNew = hunk.newText.replace(/\r\n/g, '\n')
    if (normalizedOld.trim() === normalizedNew.trim()) {
      throw new Error(
        `No-op hunk in "${relPath}": oldText and newText are identical ("${normalizedOld.slice(0, 80)}...").`,
      )
    }
    const idx = updated.indexOf(normalizedOld)
    if (idx !== -1) {
      const secondIdx = updated.indexOf(normalizedOld, idx + normalizedOld.length)
      if (secondIdx !== -1) {
        throw new Error(
          `Ambiguous hunk oldText in "${relPath}" (matches multiple locations): "${normalizedOld.slice(0, 80)}..."`,
        )
      }
      updated =
        updated.slice(0, idx) + normalizedNew + updated.slice(idx + normalizedOld.length)
      continue
    }

    // Deterministic unique whitespace-trimmed line-block fallback
    const fileLines = updated.split('\n')
    const oldLines = normalizedOld.split('\n')
    while (oldLines.length > 0 && oldLines[oldLines.length - 1]?.trim() === '') oldLines.pop()
    const trimmedOld = oldLines.map((l) => l.trim())
    const matches: number[] = []
    if (trimmedOld.length > 0) {
      for (let i = 0; i <= fileLines.length - trimmedOld.length; i++) {
        let allMatch = true
        for (let j = 0; j < trimmedOld.length; j++) {
          if ((fileLines[i + j]?.trim() ?? '') !== trimmedOld[j]) {
            allMatch = false
            break
          }
        }
        if (allMatch) matches.push(i)
      }
    }
    if (matches.length === 1 && matches[0] !== undefined) {
      const startLine = matches[0]
      fileLines.splice(startLine, trimmedOld.length, ...normalizedNew.split('\n'))
      updated = fileLines.join('\n')
      continue
    }

    throw new Error(
      `Could not locate hunk oldText in "${relPath}": "${normalizedOld.slice(0, 80)}..."`,
    )
  }
  return updated
}

/**
 * Applies structured file edits or surgical hunks in a temporary detached git worktree
 * at `baseCommit` and extracts a verified unified diff (`solution.patch`), guaranteeing
 * line-accurate hunks without touching the original repository.
 */
export async function generateVerifiedPatchFromUpdates(params: {
  readonly repositoryPath: string
  readonly baseCommit: string
  readonly fileUpdates: readonly FileUpdate[]
}): Promise<string> {
  if (params.fileUpdates.length === 0) {
    throw new Error('Generated solution produced empty fileUpdates.')
  }
  const repoRoot = resolve(params.repositoryPath)
  const worktreeDir = await mkdtemp(join(tmpdir(), 'ownward-patch-'))

  try {
    for (const upd of params.fileUpdates) {
      assertSolutionTargetAllowed(upd.path)
    }

    let usingWorktree = false
    try {
      await execFileAsync(
        'git',
        ['-C', repoRoot, 'worktree', 'add', '--detach', worktreeDir, params.baseCommit],
        { timeout: 20_000 },
      )
      usingWorktree = true
    } catch {
      await execFileAsync('git', ['init', worktreeDir], { timeout: 10_000 })
      for (const upd of params.fileUpdates) {
        const rel = ensureSafeRelPath(upd.path)
        const srcPath = join(repoRoot, rel)
        const dstPath = join(worktreeDir, rel)
        await mkdir(dirname(dstPath), { recursive: true })
        if (upd.action === 'modify' || upd.action === 'patch_hunks') {
          const original = await readFile(srcPath, 'utf8')
          await writeFile(dstPath, original, 'utf8')
        }
      }
      await execFileAsync('git', ['-C', worktreeDir, 'add', '.'], { timeout: 10_000 })
      await execFileAsync(
        'git',
        [
          '-C',
          worktreeDir,
          '-c',
          'user.name=Ownward',
          '-c',
          'user.email=builder@ownward.local',
          'commit',
          '--allow-empty',
          '-m',
          'baseline',
        ],
        { timeout: 10_000 },
      )
    }

    for (const upd of params.fileUpdates) {
      const rel = assertSolutionTargetAllowed(upd.path)
      const target = join(worktreeDir, rel)
      await mkdir(dirname(target), { recursive: true })

      if (upd.action === 'ast_edits' && upd.astEdits && upd.astEdits.length > 0) {
        const original = await readFile(target, 'utf8')
        const next = applyAstAnchorEdits({
          filePath: rel,
          originalContent: original,
          edits: upd.astEdits,
        })
        await writeFile(target, next, 'utf8')
      } else if (upd.action === 'patch_hunks' && upd.hunks && upd.hunks.length > 0) {
        const original = await readFile(target, 'utf8')
        const next = applySurgicalHunks(original, upd.hunks, rel)
        await writeFile(target, next, 'utf8')
      } else if (upd.content !== undefined) {
        await writeFile(target, upd.content.replace(/\r\n/g, '\n'), 'utf8')
      } else {
        throw new Error(
          `File update for "${rel}" (${upd.action}) is missing both content and hunks.`,
        )
      }
    }

    await execFileAsync('git', ['-C', worktreeDir, 'add', '-A'], { timeout: 10_000 })
    const { stdout: patch } = await execFileAsync(
      'git',
      ['-C', worktreeDir, 'diff', '--cached', '--binary'],
      { timeout: 15_000, maxBuffer: 10 * 1024 * 1024 },
    )

    if (!patch.trim()) {
      throw new Error('Generated solution produced an empty diff against the baseline commit.')
    }

    if (usingWorktree) {
      await execFileAsync('git', ['-C', repoRoot, 'worktree', 'remove', '--force', worktreeDir], {
        timeout: 15_000,
      }).catch(() => undefined)
    }

    return patch
  } finally {
    await rm(worktreeDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

/**
 * Ensures every pass_to_pass path exists in the inspected baseline test list,
 * and appends related existing module test suites matching candidate domain hints.
 */
export function resolveGroundedRegressionTests(
  requestedPaths: readonly string[],
  candidateRelatedTests: readonly string[],
  snapshot: RepositorySnapshot,
  candidateHints: readonly string[] = [],
): string[] {
  const validTests = new Set(snapshot.testFiles.map((f) => f.path))
  const grounded = requestedPaths
    .map((p) => p.replace(/\\/g, '/').replace(/^\/+/, ''))
    .filter((p) => validTests.has(p))

  const baseList =
    grounded.length > 0
      ? grounded
      : candidateRelatedTests
          .map((p) => p.replace(/\\/g, '/').replace(/^\/+/, ''))
          .filter((p) => validTests.has(p))

  const result = baseList.length > 0 ? [...baseList] : snapshot.testFiles.slice(0, 2).map((f) => f.path)

  const STOP = new Set(['check', 'checks', 'string', 'test', 'tests', 'index', 'core', 'classic', 'mini', 'add'])
  const hintTokens = new Set(
    candidateHints
      .flatMap((h) => h.toLowerCase().split(/[^a-z0-9]+/))
      .filter((tok) => tok.length >= 4 && !STOP.has(tok)),
  )

  if (hintTokens.size > 0) {
    let added = 0
    for (const tf of snapshot.testFiles) {
      if (added >= 2) break
      if (result.includes(tf.path)) continue
      const baseName = basename(tf.path).toLowerCase().replace(/\.(test|spec)\.(ts|js|py)$/, '')
      if (hintTokens.has(baseName)) {
        result.push(tf.path)
        added += 1
      }
    }
  }

  return [...new Set(result)]
}

export function computeSha256(content: string): string {
  return createHash('sha256').update(content.replace(/\r\n/g, '\n'), 'utf8').digest('hex')
}

async function collectBarrelExports(
  repoRoot: string,
  entryRelPath: string,
  allRepoPaths: ReadonlySet<string>,
  visited = new Set<string>(),
): Promise<Set<string>> {
  const exports = new Set<string>()
  const norm = entryRelPath.replace(/\\/g, '/').replace(/^\/+/, '')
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
          const nested = await collectBarrelExports(repoRoot, `${stem}${ext}`, allRepoPaths, visited)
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
 * Performs fast deterministic sanity checks on generated feature test files before
 * investing model budget in reference implementation or Harbor container execution.
 */
export async function verifyGeneratedTestsLocally(
  tests: IndependentTestsPlan,
  snapshot: RepositorySnapshot,
): Promise<{ readonly valid: boolean; readonly errors: readonly string[] }> {
  const errors: string[] = []
  if (tests.testFiles.length === 0) {
    errors.push('No feature test files generated.')
    return { valid: false, errors }
  }

  const allRepoPaths = new Set([
    ...snapshot.sourceFiles.map((f) => f.path),
    ...snapshot.testFiles.map((f) => f.path),
  ])
  const BASELINE_CONSTRUCTORS = new Set(['number', 'string', 'boolean', 'bigint', 'array', 'object'])

  for (const tf of tests.testFiles) {
    const dest = tf.repoRelativeDestinationPath.replace(/\\/g, '/').replace(/^\/+/, '')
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
    for (const imp of tf.content.matchAll(/import\s+(?:\*\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)|\{[^}]+\})?\s*from\s+["'](\.[^"']+)["']/g)) {
      const nsAlias = imp[1]
      const spec = imp[2]
      if (!spec) continue
      const stem = normalize(join(baseDir, spec)).replace(/\\/g, '/').replace(/\.(js|mjs|cjs)$/, '')
      const resolvedPath = ['.ts', '.tsx', '.js', '.mjs', '/index.ts', '/index.js']
        .map((ext) => `${stem}${ext}`)
        .find((cand) => allRepoPaths.has(cand))
      if (!resolvedPath) {
        errors.push(`Feature test "${tf.testFileName}" has ungrounded relative import "${spec}".`)
        continue
      }
      if (nsAlias && resolvedPath.endsWith('.ts')) {
        const exports = await collectBarrelExports(snapshot.rootPath, resolvedPath, allRepoPaths)
        if (exports.size > 0) {
          for (const callMatch of tf.content.matchAll(
            new RegExp(`\\b${nsAlias}\\.([A-Za-z_$][A-Za-z0-9_$]*)\\s*\\(`, 'g'),
          )) {
            const fnName = callMatch[1]
            if (fnName && BASELINE_CONSTRUCTORS.has(fnName) && !exports.has(fnName)) {
              errors.push(
                `Feature test "${tf.testFileName}" calls "${nsAlias}.${fnName}()" on "${resolvedPath}", which does not export "${fnName}" in the baseline.`,
              )
            }
          }
        }
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  }
}

/**
 * Builds a complete Harbor v0.25.x task package specification from repository-agnostic
 * detected snapshot commands and generated task artifacts.
 */
export function buildHarborTaskSpec(params: {
  readonly sourceRepo: string
  readonly repositoryUrl: string
  readonly baseCommit: string
  readonly license: string
  readonly snapshot: RepositorySnapshot
  readonly candidate: CandidateFeature
  readonly requirements: FeatureRequirements
  readonly tests: IndependentTestsPlan
  readonly solutionPatch: string
  readonly baseDockerImage?: string
}): HarborTaskSpec {
  const { snapshot, candidate, requirements, tests } = params
  const pmInstallCmd =
    snapshot.packageManager === 'pnpm'
      ? `RUN npm install -g pnpm@${snapshot.packageManagerVersion ?? '10.12.1'}\n`
      : snapshot.packageManager === 'yarn'
        ? 'RUN corepack enable\n'
        : ''

  const installDepsCmd =
    snapshot.packageManager === 'pnpm'
      ? 'pnpm install --frozen-lockfile'
      : snapshot.packageManager === 'yarn'
        ? 'yarn install --frozen-lockfile'
        : 'npm ci'

  const buildStep = snapshot.buildCommand ? ` && ${snapshot.buildCommand}` : ''
  const baseImage = params.baseDockerImage ?? DEFAULT_PINNED_NODE_IMAGE

  const dockerfile = `FROM ${baseImage}

RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*

${pmInstallCmd}WORKDIR /workspace

RUN git clone ${params.repositoryUrl} /workspace \\
  && git checkout ${params.baseCommit} \\
  && ${installDepsCmd}${buildStep}
`

  const solveBuild = snapshot.buildCommand ? `${snapshot.buildCommand}\n` : ''
  const solveScript = `#!/usr/bin/env bash
set -euo pipefail

cd /workspace
git apply /solution/solution.patch
${solveBuild}`

  const groundedRegression = resolveGroundedRegressionTests(
    tests.passToPassTestFiles,
    candidate.existingRelatedTestFiles,
    snapshot,
  )

  const regressionFiles = groundedRegression
    .map((p) => ensureSafeRelPath(p))
    .join(' \\\n  ')

  const stageCommands = tests.testFiles
    .map(
      (tf) =>
        `mkdir -p "$(dirname "${ensureSafeRelPath(tf.repoRelativeDestinationPath)}")"\ncp "/tests/${tf.testFileName}" "${ensureSafeRelPath(tf.repoRelativeDestinationPath)}"`,
    )
    .join('\n')

  const featureTargets = tests.testFiles
    .map((tf) => ensureSafeRelPath(tf.repoRelativeDestinationPath))
    .join(' \\\n  ')

  const testCmd = snapshot.testCommandPrefix
  const buildCheckInTest = snapshot.buildCommand
    ? `if ! ${snapshot.buildCommand}; then\n  echo "Build failed"\n  echo "0" > "$REWARD_FILE"\n  exit 0\nfi\n`
    : ''

  const testScript = `#!/usr/bin/env bash
set -u

mkdir -p /logs/verifier
REWARD_FILE="/logs/verifier/reward.txt"

cd /workspace

${buildCheckInTest}
REGRESSION_EXIT=0
${testCmd} --reporter=json --outputFile=/tmp/regression.json \\
  ${regressionFiles} || REGRESSION_EXIT=$?

${stageCommands}

FEATURE_EXIT=0
${testCmd} --reporter=json --outputFile=/tmp/feature.json \\
  ${featureTargets} || FEATURE_EXIT=$?

cp /tmp/regression.json /logs/verifier/regression.json 2>/dev/null || true
cp /tmp/feature.json /logs/verifier/feature.json 2>/dev/null || true

node -e '
const fs = require("node:fs");
let regOk = true;
let regPassed = 0;
let regTotal = 0;
try {
  const reg = JSON.parse(fs.readFileSync("/tmp/regression.json", "utf8"));
  regPassed = reg.numPassedTests || 0;
  regTotal = reg.numTotalTests || 0;
  regOk = reg.success === true && reg.numFailedTests === 0 && reg.numFailedTestSuites === 0;
} catch {
  regOk = false;
}

let featPassed = 0;
let featTotal = 0;
let featTypecheckFailed = false;
try {
  const feat = JSON.parse(fs.readFileSync("/tmp/feature.json", "utf8"));
  const allAssertions = (feat.testResults || []).flatMap((r) => r.assertionResults || []);
  featTypecheckFailed = allAssertions.some((a) => a.meta && a.meta.typecheck === true && a.status === "failed");
  const runtimeAssertions = allAssertions.filter((a) => !(a.meta && a.meta.typecheck === true));
  if (runtimeAssertions.length > 0) {
    featTotal = runtimeAssertions.length;
    featPassed = runtimeAssertions.filter((a) => a.status === "passed").length;
  } else {
    featPassed = feat.numPassedTests || 0;
    featTotal = feat.numTotalTests || 0;
  }
} catch {
  console.log("VERIFIER_SUMMARY regOk=" + regOk + " feat=parse_error reward=0");
  fs.writeFileSync("/logs/verifier/reward.txt", "0\\n");
  process.exit(0);
}

let reward = 0;
if (!regOk || featTypecheckFailed || featTotal <= 0) {
  reward = 0;
} else if (featPassed === featTotal) {
  reward = 1;
} else {
  reward = featPassed / featTotal;
}

console.log(
  "VERIFIER_SUMMARY regPassed=" + regPassed + "/" + regTotal +
  " regOk=" + regOk +
  " featPassed=" + featPassed + "/" + featTotal +
  " reward=" + reward
);
fs.writeFileSync("/logs/verifier/reward.txt", String(reward) + "\\n");
'
`

  const extraTestFiles: Record<string, string> = {}
  for (const tf of tests.testFiles) {
    extraTestFiles[tf.testFileName] = tf.content
  }

  return {
    taskSlug: candidate.slug,
    instruction: requirements.instructionMarkdown,
    solutionPatch: params.solutionPatch,
    failToPass: tests.failToPassIdentifiers,
    passToPass: groundedRegression,
    testScript,
    solveScript,
    extraTestFiles,
    dockerfile,
    toml: {
      schema_version: HARBOR_SCHEMA_VERSION,
      task: {
        name: `ownward/${candidate.slug}`,
        authors: [{ name: 'Ownward', email: 'team@ownward.dev' }],
      },
      metadata: {
        description: requirements.title,
        difficulty_explanation: candidate.rationale,
        category: candidate.category,
        tags: [candidate.category, snapshot.testRunner, 'automated'].filter(
          (t) => t !== 'unknown',
        ),
        source_repo: params.sourceRepo,
        base_commit: params.baseCommit,
        license: params.license,
      },
      environment: {
        os: 'linux',
        network_mode: 'no-network',
        cpus: 2,
        memory_mb: 4096,
      },
      agent: { timeout_sec: 300 },
      verifier: { timeout_sec: 300, environment_mode: 'shared' },
    },
  }
}
