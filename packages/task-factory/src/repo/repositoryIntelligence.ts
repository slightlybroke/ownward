import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import { basename, join, normalize, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export interface RepoFileEntry {
  readonly path: string
  readonly sizeBytes: number
  readonly kind: 'source' | 'test' | 'manifest' | 'doc'
}

export interface WorkspacePackageSummary {
  readonly name: string
  readonly path: string
  readonly entryPoints: readonly string[]
}

export interface TodoEntry {
  readonly file: string
  readonly line: number
  readonly text: string
}

export interface SkippedTestEntry {
  readonly file: string
  readonly line: number
  readonly text: string
}

export interface RepositoryCapabilityInventory {
  readonly exportedSymbols: readonly string[]
  readonly exportedFunctionsAndClasses: readonly string[]
  readonly validationChecks: readonly string[]
  readonly stringFormats: readonly string[]
  readonly supportedLocales: readonly string[]
  readonly jsonSchemaCapabilities: readonly string[]
  readonly transformations: readonly string[]
  readonly explicitTodos: readonly TodoEntry[]
  readonly skippedTests: readonly SkippedTestEntry[]
  readonly documentedUnsupported: readonly TodoEntry[]
}

export interface RepositorySnapshot {
  readonly rootPath: string
  readonly actualCommit: string
  readonly packageManager: 'pnpm' | 'npm' | 'yarn' | 'unknown'
  readonly packageManagerVersion?: string
  readonly testRunner: 'vitest' | 'jest' | 'node-test' | 'pytest' | 'unknown'
  readonly buildCommand?: string
  readonly testCommandPrefix: string
  readonly license?: string
  readonly packages: readonly WorkspacePackageSummary[]
  readonly sourceFiles: readonly RepoFileEntry[]
  readonly testFiles: readonly RepoFileEntry[]
  readonly sampleExcerpts: Readonly<Record<string, string>>
  readonly existingSymbolsHint: readonly string[]
  readonly inventory?: RepositoryCapabilityInventory
}

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'out',
  'build',
  'coverage',
  '.turbo',
  '.next',
  '.local',
  '.antigravity',
])

const SENSITIVE_FILENAMES = new Set([
  '.env',
  '.env.local',
  '.env.development',
  '.env.production',
  '.env.test',
  '.npmrc',
  '.pypirc',
  '.netrc',
  'credentials.json',
  'secrets.json',
  'service-account.json',
  'tsconfig.tsbuildinfo',
])

const MAX_ENUMERATED_FILES = 2_500
const MAX_EXCERPT_BYTES = 2_500

export function isSensitiveRepoPath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/').toLowerCase()
  const base = basename(normalized)
  if (SENSITIVE_FILENAMES.has(base)) return true
  if (base.startsWith('.env')) return true
  if (/\.(pem|key|p12|pfx|jks|keystore)$/i.test(base)) return true
  if (/^id_(rsa|ed25519|ecdsa)/i.test(base)) return true
  if (/(^|\/)\.(local|ssh|aws|gnupg)(\/|$)/.test(normalized)) return true
  return false
}

export function isRealPathWithinRoot(realRoot: string, realTarget: string): boolean {
  const normalizedRoot = resolve(realRoot)
  const normalizedTarget = resolve(realTarget)
  return (
    normalizedTarget === normalizedRoot ||
    normalizedTarget.startsWith(normalizedRoot + sep)
  )
}

/**
 * Resolves a candidate repository-relative path safely, preventing path traversal,
 * symlink escape, and sensitive credential reads.
 */
export async function resolveSafeRepoFile(
  repoRoot: string,
  relPath: string,
): Promise<string | null> {
  const cleaned = normalize(relPath).replace(/\\/g, '/').replace(/^\/+/, '')
  if (!cleaned || cleaned.startsWith('..') || cleaned.includes('/../')) {
    return null
  }
  if (isSensitiveRepoPath(cleaned)) {
    return null
  }

  const candidate = resolve(repoRoot, cleaned)
  const realRoot = await realpath(repoRoot)
  if (!isRealPathWithinRoot(realRoot, candidate)) {
    return null
  }

  try {
    const lst = await lstat(candidate)
    if (lst.isSymbolicLink() || !lst.isFile()) {
      return null
    }
    const realTarget = await realpath(candidate)
    if (!isRealPathWithinRoot(realRoot, realTarget)) {
      return null
    }
    return realTarget
  } catch {
    return null
  }
}

async function readJsonSafe(filePath: string): Promise<Record<string, unknown> | undefined> {
  try {
    const raw = await readFile(filePath, 'utf8')
    return JSON.parse(raw) as Record<string, unknown>
  } catch {
    return undefined
  }
}

function detectPackageManager(pkgJson?: Record<string, unknown>, rootPath?: string): {
  pm: RepositorySnapshot['packageManager']
  version?: string
} {
  const pmField = typeof pkgJson?.['packageManager'] === 'string' ? pkgJson['packageManager'] : undefined
  if (pmField) {
    const [name, version] = pmField.split('@')
    if (name === 'pnpm' || name === 'npm' || name === 'yarn') {
      return { pm: name, ...(version ? { version } : {}) }
    }
  }

  if (rootPath) {
    if (existsSync(join(rootPath, 'pnpm-lock.yaml')) || existsSync(join(rootPath, 'pnpm-workspace.yaml'))) {
      return { pm: 'pnpm' }
    }
    if (existsSync(join(rootPath, 'yarn.lock'))) return { pm: 'yarn' }
    if (existsSync(join(rootPath, 'package-lock.json'))) return { pm: 'npm' }
  }
  return { pm: 'unknown' }
}

function detectTestRunner(
  rootPkg?: Record<string, unknown>,
  testFiles: readonly RepoFileEntry[] = [],
): RepositorySnapshot['testRunner'] {
  const scripts = rootPkg?.['scripts'] as Record<string, unknown> | undefined
  const deps = {
    ...(rootPkg?.['dependencies'] as Record<string, unknown> | undefined),
    ...(rootPkg?.['devDependencies'] as Record<string, unknown> | undefined),
  }

  const testScript = typeof scripts?.['test'] === 'string' ? scripts['test'] : ''
  if (/vitest/i.test(testScript) || 'vitest' in deps) return 'vitest'
  if (/jest/i.test(testScript) || 'jest' in deps) return 'jest'
  if (/node --test/i.test(testScript)) return 'node-test'
  if (testFiles.some((f) => f.path.endsWith('.py'))) return 'pytest'
  return 'unknown'
}

/**
 * Ranks repository files so primary library source & test files under `src/`
 * sort ahead of benchmarks, docs, build outputs, and legacy test directories.
 */
function scorePathRelevance(relPath: string): number {
  let score = 0
  if (/(^|\/)src\//.test(relPath)) score += 20
  if (/\.tsx?$/.test(relPath)) score += 10
  if (/\.d\.ts$/.test(relPath)) score -= 50
  if (/(^|\/)(bench|benchmarks|docs|website|examples|playground|resolution|treeshake|tsc)\//.test(relPath)) {
    score -= 30
  }
  if (/schemas|formats|core|types|checks|utils|regex/.test(relPath)) score += 6
  if (/index\.(ts|js|py)$/.test(relPath)) score += 3
  if (/locales|fixture|mock/.test(relPath)) score -= 5
  return score
}

/**
 * Inspects a local git checkout cleanly in read-only mode without executing
 * repository code, following symlinks out of root, or reading credentials/secrets.
 */
export async function inspectRepository(params: {
  readonly repositoryPath: string
  readonly expectedCommit?: string
  readonly maxSampleFiles?: number
}): Promise<RepositorySnapshot> {
  const rootPath = resolve(params.repositoryPath)
  if (!existsSync(rootPath)) {
    throw new Error(`Repository path does not exist: ${rootPath}`)
  }
  const realRoot = await realpath(rootPath)

  let actualCommit = params.expectedCommit ?? 'unknown'
  try {
    const { stdout } = await execFileAsync('git', ['-C', realRoot, 'rev-parse', 'HEAD'], {
      timeout: 10_000,
    })
    actualCommit = stdout.trim()
  } catch {
    // Allow non-git test fixtures while keeping explicit commit mismatch checks when git exists
  }

  if (
    params.expectedCommit &&
    actualCommit !== 'unknown' &&
    actualCommit.toLowerCase() !== params.expectedCommit.toLowerCase()
  ) {
    throw new Error(
      `Repository baseline commit mismatch at ${rootPath}: expected ${params.expectedCommit}, got ${actualCommit}`,
    )
  }

  const rootPkg = await readJsonSafe(join(realRoot, 'package.json'))
  const { pm, version: pmVersion } = detectPackageManager(rootPkg, realRoot)

  const sourceFiles: RepoFileEntry[] = []
  const testFiles: RepoFileEntry[] = []
  const packages: WorkspacePackageSummary[] = []

  async function walk(dir: string): Promise<void> {
    if (sourceFiles.length + testFiles.length >= MAX_ENUMERATED_FILES) return
    const entries = await readdir(dir, { withFileTypes: true })
    entries.sort((a, b) => a.name.localeCompare(b.name))

    for (const entry of entries) {
      if (sourceFiles.length + testFiles.length >= MAX_ENUMERATED_FILES) break
      if (entry.name.startsWith('.') || IGNORED_DIRS.has(entry.name) || entry.isSymbolicLink()) {
        continue
      }

      const abs = join(dir, entry.name)
      const rel = relative(realRoot, abs).replace(/\\/g, '/')
      if (isSensitiveRepoPath(rel)) continue

      if (entry.isDirectory()) {
        const realDir = await realpath(abs)
        if (!isRealPathWithinRoot(realRoot, realDir)) continue

        const subPkg = await readJsonSafe(join(realDir, 'package.json'))
        if (subPkg && typeof subPkg['name'] === 'string') {
          packages.push({
            name: subPkg['name'],
            path: rel,
            entryPoints: extractEntryPoints(subPkg),
          })
        }
        await walk(realDir)
      } else if (entry.isFile()) {
        if (entry.name.endsWith('.d.ts')) continue
        if (!/\.(ts|tsx|js|mjs|cjs|py)$/i.test(entry.name)) continue
        const info = await lstat(abs)
        if (info.isSymbolicLink()) continue

        if (/(\.test\.|\.spec\.|_test\.py$)/i.test(entry.name) || /\/__tests__\//i.test(rel)) {
          testFiles.push({ path: rel, sizeBytes: info.size, kind: 'test' })
        } else {
          // Skip generated JS mirrors when a workspace uses `src/` TypeScript sources
          if (/\.(js|mjs|cjs)$/i.test(entry.name) && !/(^|\/)src\//.test(rel)) {
            continue
          }
          sourceFiles.push({ path: rel, sizeBytes: info.size, kind: 'source' })
        }
      }
    }
  }

  await walk(realRoot)

  sourceFiles.sort(
    (a, b) => scorePathRelevance(b.path) - scorePathRelevance(a.path) || a.path.localeCompare(b.path),
  )
  testFiles.sort(
    (a, b) => scorePathRelevance(b.path) - scorePathRelevance(a.path) || a.path.localeCompare(b.path),
  )

  const testRunner = detectTestRunner(rootPkg, testFiles)
  const scripts = rootPkg?.['scripts'] as Record<string, unknown> | undefined
  const buildCommand =
    typeof scripts?.['build'] === 'string'
      ? pm === 'pnpm'
        ? 'pnpm build'
        : pm === 'yarn'
          ? 'yarn build'
          : 'npm run build'
      : undefined

  const testCommandPrefix =
    testRunner === 'vitest'
      ? pm === 'pnpm'
        ? 'pnpm exec vitest run'
        : 'npx vitest run'
      : testRunner === 'jest'
        ? 'npx jest'
        : 'npm test --'

  const sampleExcerpts: Record<string, string> = {}
  const maxSamples = params.maxSampleFiles ?? 8
  const candidateFiles = prioritizeSampleFiles(sourceFiles, testFiles).slice(0, maxSamples)
  const existingSymbolsHint: string[] = []

  for (const relPath of candidateFiles) {
    const safePath = await resolveSafeRepoFile(realRoot, relPath)
    if (!safePath) continue
    try {
      const content = await readFile(safePath, 'utf8')
      sampleExcerpts[relPath] =
        content.length > MAX_EXCERPT_BYTES
          ? content.slice(0, MAX_EXCERPT_BYTES) + '\n/* ...truncated... */'
          : content

      for (const match of content.matchAll(
        /export\s+(?:function|const|class|type|interface)\s+([A-Za-z0-9_$]+)/g,
      )) {
        if (match[1] && existingSymbolsHint.length < 120 && !existingSymbolsHint.includes(match[1])) {
          existingSymbolsHint.push(match[1])
        }
      }
    } catch {
      // ignore unreadable file
    }
  }

  const license = typeof rootPkg?.['license'] === 'string' ? rootPkg['license'] : undefined

  const inventory = await buildRepositoryCapabilityInventory({
    realRoot,
    sourceFiles,
    testFiles,
  })

  return {
    rootPath: realRoot,
    actualCommit,
    packageManager: pm,
    ...(pmVersion !== undefined ? { packageManagerVersion: pmVersion } : {}),
    testRunner,
    ...(buildCommand !== undefined ? { buildCommand } : {}),
    testCommandPrefix,
    ...(license !== undefined ? { license } : {}),
    packages,
    sourceFiles,
    testFiles,
    sampleExcerpts,
    existingSymbolsHint,
    inventory,
  }
}

async function buildRepositoryCapabilityInventory(params: {
  readonly realRoot: string
  readonly sourceFiles: readonly RepoFileEntry[]
  readonly testFiles: readonly RepoFileEntry[]
}): Promise<RepositoryCapabilityInventory> {
  const exportedSymbols = new Set<string>()
  const exportedFunctionsAndClasses = new Set<string>()
  const validationChecks = new Set<string>()
  const stringFormats = new Set<string>()
  const supportedLocales = new Set<string>()
  const jsonSchemaCapabilities = new Set<string>()
  const transformations = new Set<string>()
  const explicitTodos: TodoEntry[] = []
  const skippedTests: SkippedTestEntry[] = []
  const documentedUnsupported: TodoEntry[] = []

  const primarySources = params.sourceFiles.filter(
    (f) =>
      f.sizeBytes <= 250_000 &&
      !/(^|\/)(bench|benchmarks|playground|resolution|treeshake|tsc|fixture|mock)\//.test(f.path),
  )

  for (const sf of primarySources.slice(0, 450)) {
    const localeFileMatch = sf.path.match(/(?:^|\/)locales\/([a-z]{2}(?:-[a-z0-9]{2,4})?)\.(?:ts|js|py)$/i)
    if (localeFileMatch?.[1] && localeFileMatch[1] !== 'index') {
      supportedLocales.add(localeFileMatch[1])
    }

    const safePath = await resolveSafeRepoFile(params.realRoot, sf.path)
    if (!safePath) continue

    let content: string
    try {
      content = await readFile(safePath, 'utf8')
    } catch {
      continue
    }

    // Exported symbols & functions/classes (TS/JS + Python)
    for (const m of content.matchAll(
      /\bexport\s+(?:async\s+)?(function|class|const|let|type|interface|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g,
    )) {
      const kind = m[1]
      const name = m[2]
      if (!name) continue
      if (exportedSymbols.size < 600) exportedSymbols.add(name)
      if ((kind === 'function' || kind === 'class') && exportedFunctionsAndClasses.size < 300) {
        exportedFunctionsAndClasses.add(name)
      }
    }
    for (const m of content.matchAll(/\bexport\s*\{([^}]+)\}/g)) {
      const body = m[1] ?? ''
      for (const part of body.split(',')) {
        const cleaned = part.trim()
        if (!cleaned || /^type\s+/.test(cleaned)) continue
        const asMatch = cleaned.match(/\bas\s+([A-Za-z_$][A-Za-z0-9_$]*)$/)
        const sym = asMatch ? asMatch[1] : cleaned.split(/\s+/)[0]
        if (sym && exportedSymbols.size < 600) exportedSymbols.add(sym)
      }
    }
    if (sf.path.endsWith('.py')) {
      for (const m of content.matchAll(/^(?:def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/gm)) {
        const name = m[1]
        if (name && !name.startsWith('_')) {
          if (exportedSymbols.size < 600) exportedSymbols.add(name)
          if (exportedFunctionsAndClasses.size < 300) exportedFunctionsAndClasses.add(name)
        }
      }
    }

    // Locale re-exports in locales/index.*
    if (/(?:^|\/)locales\/index\.(?:ts|js)$/i.test(sf.path)) {
      for (const m of content.matchAll(/\bas\s+([a-z]{2}(?:_[A-Z]{2}|-[A-Za-z0-9]+)?)\b/g)) {
        if (m[1]) supportedLocales.add(m[1])
      }
    }

    // Validation checks
    if (/checks?\.(?:ts|js|py)$|validators?\.(?:ts|js|py)$/i.test(sf.path)) {
      for (const m of content.matchAll(
        /\b(?:export\s+(?:const|function|interface|class)\s+([A-Za-z_$][A-Za-z0-9_$]*)|_([a-z][A-Za-z0-9_]+)\s*\()/g,
      )) {
        const name = m[1] ?? m[2]
        if (name && validationChecks.size < 200) validationChecks.add(name)
      }
    }

    // String formats (from format unions, regex modules, or format dictionaries)
    if (/regex|format|checks|schemas/i.test(sf.path)) {
      for (const m of content.matchAll(
        /(?:format:\s*["']([a-z0-9_-]{2,32})["']|\|\s*["']([a-z0-9_-]{2,32})["'])/gi,
      )) {
        const fmt = m[1] ?? m[2]
        if (fmt && stringFormats.size < 150) stringFormats.add(fmt)
      }
      if (/regexes\.(?:ts|js)$/i.test(sf.path)) {
        for (const m of content.matchAll(/\bexport\s+(?:const|function)\s+([A-Za-z0-9_$]+)/g)) {
          if (m[1] && stringFormats.size < 150) stringFormats.add(m[1])
        }
      }
    }

    // JSON Schema capabilities
    if (/json-schema/i.test(sf.path)) {
      for (const m of content.matchAll(/["'](draft-\d+(?:-\d+)?|openapi-\d+\.\d+)["']/g)) {
        if (m[1]) jsonSchemaCapabilities.add(`target:${m[1]}`)
      }
      for (const m of content.matchAll(/\bexport\s+(?:const|function)\s+([A-Za-z0-9_$]*Processor[A-Za-z0-9_$]*|toJSONSchema[A-Za-z0-9_$]*)/g)) {
        if (m[1]) jsonSchemaCapabilities.add(m[1])
      }
      if (/\bjson\.nullable\s*=\s*true\b/.test(content)) {
        jsonSchemaCapabilities.add('openapi-3.0:nullable')
      }
      if (/\bmetadataRegistry\b/.test(content)) {
        jsonSchemaCapabilities.add('metadataRegistry')
      }
    }

    // Transformations & coercions
    if (/checks|coerce|transform|schemas/i.test(sf.path)) {
      for (const m of content.matchAll(
        /\b(_?(?:trim|toLowerCase|toUpperCase|slugify|normalize|overwrite|transform|coerce|preprocess|pipe))\b/g,
      )) {
        if (m[1] && transformations.size < 100) transformations.add(m[1])
      }
    }

    // Explicit TODOs and documented unsupported functionality
    const lines = content.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? ''
      if (explicitTodos.length < 60 && /\b(TODO|FIXME|XXX)\b[:\s]/.test(line)) {
        explicitTodos.push({ file: sf.path, line: i + 1, text: line.trim().slice(0, 140) })
      }
      if (
        documentedUnsupported.length < 60 &&
        /(?:\/\/|\/\*|\*|#).*\b(not supported|unsupported|not implemented|not yet supported)\b/i.test(line)
      ) {
        documentedUnsupported.push({ file: sf.path, line: i + 1, text: line.trim().slice(0, 140) })
      }
    }
  }

  // Skipped or commented-out tests
  for (const tf of params.testFiles.slice(0, 200)) {
    if (tf.sizeBytes > 250_000) continue
    const safePath = await resolveSafeRepoFile(params.realRoot, tf.path)
    if (!safePath) continue
    try {
      const content = await readFile(safePath, 'utf8')
      const lines = content.split(/\r?\n/)
      for (let i = 0; i < lines.length && skippedTests.length < 60; i++) {
        const line = lines[i] ?? ''
        if (
          /\b(?:test|it|describe)\.skip\s*\(|@pytest\.mark\.skip|^\s*\/\/\s*(?:test|it)\s*\(|^\s*#\s*def\s+test_/.test(
            line,
          )
        ) {
          skippedTests.push({ file: tf.path, line: i + 1, text: line.trim().slice(0, 140) })
        }
      }
    } catch {
      // ignore unreadable test file
    }
  }

  return {
    exportedSymbols: [...exportedSymbols].sort(),
    exportedFunctionsAndClasses: [...exportedFunctionsAndClasses].sort(),
    validationChecks: [...validationChecks].sort(),
    stringFormats: [...stringFormats].sort(),
    supportedLocales: [...supportedLocales].sort(),
    jsonSchemaCapabilities: [...jsonSchemaCapabilities].sort(),
    transformations: [...transformations].sort(),
    explicitTodos,
    skippedTests,
    documentedUnsupported,
  }
}

function extractEntryPoints(pkgJson: Record<string, unknown>): string[] {
  const out: string[] = []
  if (typeof pkgJson['main'] === 'string') out.push(pkgJson['main'])
  const exportsField = pkgJson['exports']
  if (exportsField && typeof exportsField === 'object') {
    for (const key of Object.keys(exportsField as Record<string, unknown>)) {
      out.push(key)
    }
  }
  return out.slice(0, 12)
}

function prioritizeSampleFiles(
  sourceFiles: readonly RepoFileEntry[],
  testFiles: readonly RepoFileEntry[],
): string[] {
  const rankedSource = [...sourceFiles]
    .sort((a, b) => {
      const diff = scorePathRelevance(b.path) - scorePathRelevance(a.path)
      return diff !== 0 ? diff : a.sizeBytes - b.sizeBytes
    })
    .slice(0, 6)
    .map((f) => f.path)

  const rankedTests = [...testFiles]
    .sort((a, b) => {
      const diff = scorePathRelevance(b.path) - scorePathRelevance(a.path)
      return diff !== 0 ? diff : a.sizeBytes - b.sizeBytes
    })
    .slice(0, 3)
    .map((f) => f.path)

  return [...rankedSource, ...rankedTests]
}

/**
 * Formats a bounded prompt summary from the inspected repository snapshot.
 */
export function formatRepositorySummaryForPrompt(
  snapshot: RepositorySnapshot,
  scope: 'focused' | 'standard' | 'wide',
): string {
  const maxFileList = scope === 'focused' ? 40 : scope === 'standard' ? 65 : 140
  const maxExcerpts = scope === 'focused' ? 3 : scope === 'standard' ? 4 : 7

  const lines: string[] = [
    `Baseline Commit: ${snapshot.actualCommit}`,
    `Package Manager: ${snapshot.packageManager}${snapshot.packageManagerVersion ? `@${snapshot.packageManagerVersion}` : ''}`,
    `Test Runner: ${snapshot.testRunner}`,
    `Build Command: ${snapshot.buildCommand ?? 'none detected'}`,
    '',
    'Workspace Packages:',
    ...(snapshot.packages.length > 0
      ? snapshot.packages.map((p) => `- ${p.name} (${p.path})`)
      : ['- (single-package repository)']),
    '',
    `Source Files (${snapshot.sourceFiles.length} total, showing top ${maxFileList} ranked):`,
    ...snapshot.sourceFiles.slice(0, maxFileList).map((f) => `- ${f.path}`),
    '',
    `Existing Test Files (${snapshot.testFiles.length} total, showing top ${maxFileList} ranked):`,
    ...snapshot.testFiles.slice(0, maxFileList).map((f) => `- ${f.path}`),
    '',
    'Detected Exported Symbols Sample:',
    snapshot.existingSymbolsHint.slice(0, 60).join(', ') || '(none)',
    '',
    ...(snapshot.inventory
      ? [
          'Repository Capability Inventory (DO NOT propose already-implemented capabilities):',
          `- Exported Functions/Classes (${snapshot.inventory.exportedFunctionsAndClasses.length}): ${snapshot.inventory.exportedFunctionsAndClasses.slice(0, 45).join(', ') || '(none)'}`,
          `- Supported Validation Checks (${snapshot.inventory.validationChecks.length}): ${snapshot.inventory.validationChecks.slice(0, 45).join(', ') || '(none)'}`,
          `- Existing String Formats (${snapshot.inventory.stringFormats.length}): ${snapshot.inventory.stringFormats.slice(0, 45).join(', ') || '(none)'}`,
          `- Supported Locales (${snapshot.inventory.supportedLocales.length}): ${snapshot.inventory.supportedLocales.join(', ') || '(none)'}`,
          `- JSON Schema Capabilities (${snapshot.inventory.jsonSchemaCapabilities.length}): ${snapshot.inventory.jsonSchemaCapabilities.slice(0, 35).join(', ') || '(none)'}`,
          `- Existing Transformations (${snapshot.inventory.transformations.length}): ${snapshot.inventory.transformations.join(', ') || '(none)'}`,
          ...(snapshot.inventory.explicitTodos.length > 0
            ? [
                `- Explicit TODOs/FIXMEs (${snapshot.inventory.explicitTodos.length}):`,
                ...snapshot.inventory.explicitTodos.slice(0, 12).map((t) => `  * ${t.file}:${t.line}: ${t.text}`),
              ]
            : ['- Explicit TODOs/FIXMEs: (none)']),
          ...(snapshot.inventory.skippedTests.length > 0
            ? [
                `- Skipped/Commented Tests (${snapshot.inventory.skippedTests.length}):`,
                ...snapshot.inventory.skippedTests.slice(0, 10).map((t) => `  * ${t.file}:${t.line}: ${t.text}`),
              ]
            : []),
          ...(snapshot.inventory.documentedUnsupported.length > 0
            ? [
                `- Documented Unsupported/Not Implemented (${snapshot.inventory.documentedUnsupported.length}):`,
                ...snapshot.inventory.documentedUnsupported.slice(0, 10).map((t) => `  * ${t.file}:${t.line}: ${t.text}`),
              ]
            : []),
          '',
        ]
      : []),
    'Grounded Source/Test File Excerpts:',
  ]

  for (const [path, excerpt] of Object.entries(snapshot.sampleExcerpts).slice(0, maxExcerpts)) {
    lines.push(`\n--- FILE: ${path} ---\n${excerpt}`)
  }

  return lines.join('\n')
}
