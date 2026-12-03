import { readFile } from 'node:fs/promises'
import { dirname, posix } from 'node:path'
import {
  DEFAULT_COMPACT_OUTPUT_TOKENS,
  getModeProfile,
  type CompletionResponse,
  type IntelligenceMode,
  type IntelligenceProvider,
  type WorkloadRole,
} from '@ownward/core'
import {
  formatRepositorySummaryForPrompt,
  resolveSafeRepoFile,
  type RepositorySnapshot,
} from '../repo/repositoryIntelligence'
import type { ClassifiedTaskFailure } from './classifier'
import { discoverSourceAnchors } from './astEditor'
import {
  CandidateDiscoverySpec,
  CriticalReviewSpec,
  FeatureRequirementsSpec,
  IndependentTestsSpec,
  ReferenceImplementationSpec,
  RepairPlanSpec,
  type CandidateFeature,
  type CriticalReviewResult,
  type FeatureRequirements,
  type IndependentTestsPlan,
  type ReferenceImplementationPlan,
  type RepairPlan,
} from './schemas'

export interface StageInvocationResult<T, R = T> {
  readonly data: T
  readonly response: CompletionResponse<R>
}

const TEST_GENERATION_MAX_OUTPUT_TOKENS = 40_960
const TEST_GENERATION_MAX_FILES_LIST = 35

const STAGE_RETRY_POLICY = {
  maxAttempts: 2,
  initialDelayMs: 3_000,
  maxDelayMs: 15_000,
} as const

function extractAnchorSlices(text: string, keywords: readonly string[], maxBudgetChars: number): string {
  const lines = text.split(/\r?\n/)
  const kwLower = keywords.map((k) => k.toLowerCase()).filter((k) => k.length >= 3)
  const ranges: Array<{ start: number; end: number }> = []

  const addMatchRange = (lineIdx: number): void => {
    const s = Math.max(0, lineIdx - 2)
    const e = Math.min(lines.length - 1, lineIdx + 6)
    const overlapping = ranges.find((r) => !(e < r.start - 1 || s > r.end + 1))
    if (overlapping) {
      overlapping.start = Math.min(overlapping.start, s)
      overlapping.end = Math.max(overlapping.end, e)
    } else {
      ranges.push({ start: s, end: e })
    }
  }

  // Pass 1: prioritize explicit domain/anchor keywords (e.g. arrayProcessor, switch, type union)
  for (let i = 0; i < lines.length && ranges.length < 10; i++) {
    const line = lines[i]
    if (!line) continue
    const low = line.toLowerCase()
    if (kwLower.some((k) => low.includes(k))) {
      addMatchRange(i)
    }
  }

  // Pass 2: backfill with top-level exported declarations if slots remain
  for (let i = 0; i < lines.length && ranges.length < 14; i++) {
    const line = lines[i]
    if (!line) continue
    if (/^export\s+(type|interface|const|function)\b/.test(line.trim())) {
      addMatchRange(i)
    }
  }

  ranges.sort((a, b) => a.start - b.start)
  const out: string[] = []
  let used = 0
  for (const r of ranges) {
    const snippet = lines.slice(r.start, r.end + 1).join('\n')
    if (used + snippet.length > maxBudgetChars) break
    out.push(`/* lines ${r.start + 1}-${r.end + 1} */\n${snippet}`)
    used += snippet.length
  }
  return out.join('\n...\n')
}

async function expandTargetContextPaths(
  snapshot: RepositorySnapshot,
  initialPaths: readonly string[],
  instructionText: string,
  maxTotalFiles = 8,
): Promise<string[]> {
  const validSourceSet = new Set(snapshot.sourceFiles.map((f) => f.path))
  const ordered: string[] = [...initialPaths]
  const seen = new Set(ordered)
  const addPath = (p: string): void => {
    const norm = p.replace(/\\/g, '/').replace(/^\/+/, '')
    if (!seen.has(norm) && validSourceSet.has(norm) && ordered.length < maxTotalFiles) {
      seen.add(norm)
      ordered.push(norm)
    }
  }

  for (const match of instructionText.matchAll(/[A-Za-z0-9_./-]+\.(?:ts|js|tsx|jsx|py)/g)) {
    addPath(match[0])
  }

  for (const rel of initialPaths.slice(0, 5)) {
    const safePath = await resolveSafeRepoFile(snapshot.rootPath, rel)
    if (!safePath) continue
    try {
      const content = await readFile(safePath, 'utf8')
      const baseDir = dirname(rel).replace(/\\/g, '/')
      for (const imp of content.matchAll(/from\s+["'](\.[^"']+)["']/g)) {
        const rawSpec = imp[1]
        if (!rawSpec) continue
        const stem = posix.normalize(posix.join(baseDir, rawSpec)).replace(/\.(js|mjs|cjs)$/, '')
        for (const ext of ['.ts', '.tsx', '.js', '/index.ts']) {
          addPath(`${stem}${ext}`)
        }
      }
    } catch {
      // ignore unreadable file
    }
  }
  return ordered.slice(0, maxTotalFiles)
}

async function readGroundedFiles(
  repoRoot: string,
  paths: readonly string[],
  maxFiles = 5,
  maxCharsPerFile = 28_000,
  keywords: readonly string[] = [],
): Promise<string> {
  const chunks: string[] = []
  for (const rel of paths.slice(0, maxFiles)) {
    const safePath = await resolveSafeRepoFile(repoRoot, rel)
    if (!safePath) {
      chunks.push(`--- FILE: ${rel} ---\n(does not exist at baseline or excluded — new file if created)`)
      continue
    }
    try {
      const text = await readFile(safePath, 'utf8')
      if (text.length <= maxCharsPerFile) {
        chunks.push(`--- FILE: ${rel} (length=${text.length} chars) ---\n${text}`)
      } else {
        const headChars = Math.max(800, Math.floor(maxCharsPerFile * 0.35))
        const tailChars = Math.max(800, Math.floor(maxCharsPerFile * 0.25))
        const middleBudget = Math.max(600, maxCharsPerFile - headChars - tailChars)
        const anchors = extractAnchorSlices(text, keywords, middleBudget)
        chunks.push(
          `--- FILE: ${rel} (LARGE FILE length=${text.length} chars — USE action="patch_hunks" with verbatim oldText snippets!) ---\n` +
          text.slice(0, headChars) +
          (anchors ? `\n/* ...relevant anchor slices... */\n${anchors}\n` : '\n/* ...middle truncated... */\n') +
          text.slice(-tailChars),
        )
      }
    } catch {
      chunks.push(`--- FILE: ${rel} ---\n(does not exist at baseline — new file if created)`)
    }
  }
  return chunks.join('\n\n')
}

export async function runCandidateDiscoveryStage(params: {
  readonly provider: IntelligenceProvider
  readonly model?: string
  readonly mode: IntelligenceMode
  readonly snapshot: RepositorySnapshot
  readonly desiredCount: number
  readonly excludedCandidateSlugs?: readonly string[]
  readonly signal?: AbortSignal
}): Promise<StageInvocationResult<readonly CandidateFeature[], { readonly candidates: readonly CandidateFeature[] }>> {
  const profile = getModeProfile(params.mode)
  const role: WorkloadRole = 'repository_discovery'
  const repoContext = formatRepositorySummaryForPrompt(params.snapshot, profile.contextScope)
  const askCount = Math.min(8, Math.max(params.desiredCount + 2, 3))
  const excludedSection =
    params.excludedCandidateSlugs && params.excludedCandidateSlugs.length > 0
      ? `\n\nDo NOT propose any of these previously failed, deferred, or excluded slugs/topics (or substantially equivalent variants): ${params.excludedCandidateSlugs.join(', ')}.`
      : ''

  const response = await params.provider.complete({
    ...(params.model !== undefined ? { model: params.model } : {}),
    mode: params.mode,
    role,
    maxTokens: DEFAULT_COMPACT_OUTPUT_TOKENS,
    allowReasoningFallback: true,
    retryPolicy: STAGE_RETRY_POLICY,
    responseSchema: CandidateDiscoverySpec,
    ...(params.signal !== undefined ? { signal: params.signal } : {}),
    system:
      'You are Ownward Task Factory discovering realistic, smaller, self-contained, independently testable feature tasks absent from a pinned codebase baseline. Focus on primary library source modules (e.g. core/classic/mini) and real existing test files with well-understood conventions. Prefer focused, single-feature additions with clear public APIs over sprawling multi-subsystem changes. Cite ONLY existing file paths in existingRelatedTestFiles. Keep rationale and baseline confirmation crisp (1-2 sentences each). Never propose features already present in the baseline.',
    prompt: `Analyze the repository snapshot below and propose ${askCount} diverse, realistic feature-development task candidates that do NOT exist yet at baseline commit ${params.snapshot.actualCommit}.${excludedSection}\n\n${repoContext}`,
  })

  if (!response.parsed) {
    throw new Error('Candidate discovery returned no parsed structured output.')
  }
  return { data: response.parsed.candidates, response }
}

export async function runRequirementsStage(params: {
  readonly provider: IntelligenceProvider
  readonly model?: string
  readonly mode: IntelligenceMode
  readonly snapshot: RepositorySnapshot
  readonly candidate: CandidateFeature
  readonly signal?: AbortSignal
}): Promise<StageInvocationResult<FeatureRequirements>> {
  const expandedReqPaths = await expandTargetContextPaths(
    params.snapshot,
    params.candidate.targetFiles,
    `${params.candidate.title}\n${params.candidate.rationale}`,
    6,
  )
  const reqKeywords = [
    ...params.candidate.slug.split('-'),
    'overwrite',
    'slugify',
    'trim',
    'normalize',
    'from "',
  ]
  const groundedContext = await readGroundedFiles(
    params.snapshot.rootPath,
    expandedReqPaths,
    6,
    7_500,
    reqKeywords,
  )

  const response = await params.provider.complete({
    ...(params.model !== undefined ? { model: params.model } : {}),
    mode: params.mode,
    role: 'requirements_generation',
    ...(params.mode === 'balanced' && params.candidate.estimatedDifficulty !== 'hard'
      ? { reasoningEffort: 'low' as const }
      : {}),
    maxTokens: DEFAULT_COMPACT_OUTPUT_TOKENS,
    allowReasoningFallback: true,
    retryPolicy: STAGE_RETRY_POLICY,
    responseSchema: FeatureRequirementsSpec,
    ...(params.signal !== undefined ? { signal: params.signal } : {}),
    system:
      'You are Ownward Task Factory writing clear, unambiguous feature specifications for benchmark tasks. Ground every file path and exported helper name in the provided baseline files (do not guess where helpers live). Describe expected public behavior, exact export paths/signatures, edge cases, error behavior, and backward compatibility without revealing solution internals. Keep instructionMarkdown well-structured and concise (under 900 words).',
    prompt: `Generate formal requirements and instruction.md content for feature candidate "${params.candidate.title}" (${params.candidate.slug}).\nRationale: ${params.candidate.rationale}\nTarget and related baseline files:\n${groundedContext}`,
  })

  if (!response.parsed) {
    throw new Error('Requirements stage returned no parsed structured output.')
  }
  return { data: response.parsed, response }
}

/**
 * Generates independent tests from ONLY the requirements & baseline test conventions
 * (never from the reference patch) to avoid circular/implementation-coupled tests.
 */
export async function runIndependentTestStage(params: {
  readonly provider: IntelligenceProvider
  readonly model?: string
  readonly mode: IntelligenceMode
  readonly snapshot: RepositorySnapshot
  readonly candidate: CandidateFeature
  readonly requirements: FeatureRequirements
  readonly repairContext?: {
    readonly previousTests: IndependentTestsPlan
    readonly errors: readonly string[]
  }
  readonly signal?: AbortSignal
}): Promise<StageInvocationResult<IndependentTestsPlan>> {
  const testSamples = await readGroundedFiles(
    params.snapshot.rootPath,
    params.candidate.existingRelatedTestFiles,
    3,
    9_000,
  )

  const entrypointHints = [
    ...params.candidate.targetFiles.filter((p) => /(?:^|\/)(?:index|checks)\.ts$/i.test(p)),
    ...params.snapshot.sourceFiles
      .map((f) => f.path)
      .filter((p) => /\/(?:classic|mini|core)\/index\.ts$/i.test(p)),
  ]
  const uniqueEntrypoints = [...new Set(entrypointHints)].slice(0, 4)
  const entrypointSamples =
    uniqueEntrypoints.length > 0
      ? await readGroundedFiles(params.snapshot.rootPath, uniqueEntrypoints, 4, 4_000)
      : ''

  const rankedTests = params.snapshot.testFiles
    .slice(0, TEST_GENERATION_MAX_FILES_LIST)
    .map((f) => `- ${f.path}`)
    .join('\n')

  const repairSection = params.repairContext
    ? `\n\nPREVIOUS TEST GENERATION FAILED DETERMINISTIC PRE-IMPLEMENTATION CHECKS:\nErrors:\n${params.repairContext.errors.map((e) => `- ${e}`).join('\n')}\n\nPrevious test files to fix:\n${params.repairContext.previousTests.testFiles.map((t) => `${t.testFileName} -> ${t.repoRelativeDestinationPath}:\n${t.content.slice(0, 3_000)}`).join('\n\n')}`
    : ''

  const response = await params.provider.complete({
    ...(params.model !== undefined ? { model: params.model } : {}),
    mode: params.mode,
    role: 'test_generation',
    ...(params.mode === 'balanced' && params.candidate.estimatedDifficulty !== 'hard'
      ? { reasoningEffort: 'low' as const }
      : {}),
    maxTokens: TEST_GENERATION_MAX_OUTPUT_TOKENS,
    allowReasoningFallback: true,
    retryPolicy: STAGE_RETRY_POLICY,
    responseSchema: IndependentTestsSpec,
    ...(params.signal !== undefined ? { signal: params.signal } : {}),
    system:
      'You are Ownward Task Factory writing independent black-box verification tests against formal requirements, verified entrypoint exports, and existing test runner conventions. Import ONLY public package entrypoints or documented module exports matching the exact directory (for example, do not place z.number() classic/mini tests under v4/core/tests/ where only _-prefixed core constructors exist). Ensure strict TypeScript compatibility (e.g. narrow discriminated unions before reading variant properties). Every test(...) / it(...) block in the new fail-to-pass feature test file(s) MUST directly verify the NEW missing functionality so that it fails cleanly on the unmodified baseline for the intended behavioral reason. Put existing-behavior regression checks in `passToPassTestFiles` (using ONLY exact existing baseline paths), not as standalone passing tests inside the fail-to-pass file. Cover thorough domain semantics (e.g. structural equality, edge cases, composition) concisely (typically 1 file under ~120 lines).',
    prompt: `Write feature test file(s) and select passToPass regression test files.\nTest Runner: ${params.snapshot.testRunner}\nKnown baseline test files:\n${rankedTests}\n\nRequirements:\n${params.requirements.instructionMarkdown}\n\nVerified Baseline Entrypoints:\n${entrypointSamples || '(none)'}\n\nExisting related test examples:\n${testSamples}${repairSection}`,
  })

  if (!response.parsed) {
    throw new Error('Test generation stage returned no parsed structured output.')
  }
  return { data: response.parsed, response }
}

async function buildSourceAnchorCatalogue(
  repoRoot: string,
  paths: readonly string[],
  maxAnchorsPerFile = 28,
): Promise<string> {
  const sections: string[] = []
  for (const rel of paths.slice(0, 5)) {
    if (!/\.(ts|tsx|js|mjs|cjs)$/i.test(rel)) continue
    const safePath = await resolveSafeRepoFile(repoRoot, rel)
    if (!safePath) continue
    try {
      const text = await readFile(safePath, 'utf8')
      const anchors = discoverSourceAnchors(rel, text).slice(0, maxAnchorsPerFile)
      if (anchors.length === 0) continue
      sections.push(
        `--- AST ANCHORS: ${rel} ---\n` +
        anchors
          .map(
            (a) =>
              `• ${a.anchorId} (lines ${a.startLine}-${a.endLine}, hash=${a.contentHash}): ${a.preview}`,
          )
          .join('\n'),
      )
    } catch {
      // ignore unreadable file
    }
  }
  return sections.join('\n\n')
}

export async function runReferenceImplementationStage(params: {
  readonly provider: IntelligenceProvider
  readonly model?: string
  readonly mode: IntelligenceMode
  readonly snapshot: RepositorySnapshot
  readonly candidate: CandidateFeature
  readonly requirements: FeatureRequirements
  readonly maxAttempts?: number
  readonly signal?: AbortSignal
}): Promise<StageInvocationResult<ReferenceImplementationPlan>> {
  const expandedPaths = await expandTargetContextPaths(
    params.snapshot,
    params.candidate.targetFiles,
    params.requirements.instructionMarkdown,
    8,
  )
  const surfaceKeywords = params.requirements.publicApiSurface
    .flatMap((s) => s.split(/[^A-Za-z0-9_$]+/))
    .filter((s) => s.length >= 3)
  const instructionSymbols = Array.from(
    new Set(
      [...params.requirements.instructionMarkdown.matchAll(/`([A-Za-z_$][A-Za-z0-9_$]{2,})`|\b(\$Zod[A-Za-z0-9_]+)\b/g)]
        .map((m) => m[1] ?? m[2] ?? '')
        .filter((s) => s.length >= 3),
    ),
  ).slice(0, 20)
  const keywords = [
    ...params.candidate.slug.split('-'),
    ...surfaceKeywords,
    ...instructionSymbols,
    '$ZodStringFormatTypes',
    'ulid',
    'xid',
    'cuid',
    'overwrite',
    'slugify',
    'trim',
    'normalize',
    'from "',
    'Processor',
    'arrayProcessor',
    'Issue',
    'Checks',
    'bag.',
    'TODO',
    'case "array"',
    'convertBaseSchema',
    'convertSchema',
  ]
  const maxCharsPerFile = expandedPaths.length <= 3 ? 40_000 : 18_000
  const grounded = await readGroundedFiles(
    params.snapshot.rootPath,
    expandedPaths,
    8,
    maxCharsPerFile,
    keywords,
  )
  const anchorCatalogue = await buildSourceAnchorCatalogue(params.snapshot.rootPath, expandedPaths)

  const response = await params.provider.complete({
    ...(params.model !== undefined ? { model: params.model } : {}),
    mode: params.mode,
    role: 'reference_implementation',
    reasoningEffort: 'medium',
    maxTokens: 32_768,
    allowReasoningFallback: true,
    retryPolicy: {
      ...STAGE_RETRY_POLICY,
      ...(params.maxAttempts !== undefined ? { maxAttempts: params.maxAttempts } : {}),
    },
    responseSchema: ReferenceImplementationSpec,
    ...(params.signal !== undefined ? { signal: params.signal } : {}),
    system:
      'You are Ownward Task Factory producing a clean, production-grade reference implementation for the stated feature requirements. When editing existing TypeScript/JavaScript files: if an AST anchor covers the exact declaration you want to replace/insert around, PREFER action="ast_edits" using exact anchorId, expectedContentHash, operation ("insert_before" | "insert_after" | "replace_span" | "remove_span"), and code; for targeted edits inside a large function or switch block, use action="patch_hunks" with minimal verbatim oldText -> newText replacements where newText differs from oldText. For new files, use action="create" with full content. You MUST return at least one non-empty item in fileUpdates. Do NOT modify test files.',
    prompt: `Implement "${params.requirements.title}" against commit ${params.snapshot.actualCommit}.\n\nRequirements:\n${params.requirements.instructionMarkdown}\n\n${anchorCatalogue ? `Discovered AST Source Anchors:\n${anchorCatalogue}\n\n` : ''}Current baseline files:\n${grounded}`,
  })

  if (!response.parsed) {
    throw new Error('Reference implementation stage returned no parsed structured output.')
  }
  if (response.parsed.fileUpdates.length === 0) {
    throw new Error('Reference implementation returned empty fileUpdates.')
  }
  for (const upd of response.parsed.fileUpdates) {
    if (upd.action === 'patch_hunks' && upd.hunks) {
      for (const h of upd.hunks) {
        if (h.oldText.replace(/\r\n/g, '\n').trim() === h.newText.replace(/\r\n/g, '\n').trim()) {
          throw new Error(
            `Reference implementation returned an identical no-op hunk for "${upd.path}".`,
          )
        }
      }
    }
  }
  return { data: response.parsed, response }
}

export async function runCriticalReviewStage(params: {
  readonly provider: IntelligenceProvider
  readonly model?: string
  readonly mode: IntelligenceMode
  readonly requirements: FeatureRequirements
  readonly tests: IndependentTestsPlan
  readonly implementation: ReferenceImplementationPlan
  readonly signal?: AbortSignal
}): Promise<StageInvocationResult<CriticalReviewResult>> {
  const response = await params.provider.complete({
    ...(params.model !== undefined ? { model: params.model } : {}),
    mode: params.mode,
    role: 'critical_review',
    maxTokens: DEFAULT_COMPACT_OUTPUT_TOKENS,
    allowReasoningFallback: true,
    retryPolicy: STAGE_RETRY_POLICY,
    responseSchema: CriticalReviewSpec,
    ...(params.signal !== undefined ? { signal: params.signal } : {}),
    system:
      'Critically review whether the instruction, tests, and reference implementation are consistent, self-contained, and free of leaked internals. Keep summary and each issue crisp (1 sentence each).',
    prompt: `Instruction:\n${params.requirements.instructionMarkdown.slice(0, 3_500)}\n\nTests:\n${params.tests.testFiles.map((t) => t.content.slice(0, 3_000)).join('\n')}\n\nImplementation Summary:\n${params.implementation.summary}`,
  })

  if (!response.parsed) {
    throw new Error('Critical review returned no parsed structured output.')
  }
  return { data: response.parsed, response }
}

export async function runBoundedRepairStage(params: {
  readonly provider: IntelligenceProvider
  readonly model?: string
  readonly mode: IntelligenceMode
  readonly snapshot: RepositorySnapshot
  readonly requirements: FeatureRequirements
  readonly currentImplementation: ReferenceImplementationPlan
  readonly currentTests: IndependentTestsPlan
  readonly failure: ClassifiedTaskFailure
  readonly maxAttempts?: number
  readonly signal?: AbortSignal
}): Promise<StageInvocationResult<RepairPlan>> {
  const targetPaths = await expandTargetContextPaths(
    params.snapshot,
    params.currentImplementation.fileUpdates.map((u) => u.path),
    params.failure.excerpt + '\n' + params.requirements.instructionMarkdown,
    9,
  )
  const baselineTarget = await readGroundedFiles(
    params.snapshot.rootPath,
    targetPaths,
    9,
    24_000,
    ['Processor', 'arrayProcessor', '$ZodIssue', 'switch', 'case ', '$ZodChecks', 'bag.', 'unique', 'TODO'],
  )
  const repairAnchorCatalogue = await buildSourceAnchorCatalogue(params.snapshot.rootPath, targetPaths)

  const scopeInstruction =
    params.failure.recommendedTarget === 'solution'
      ? 'SCOPE: Repair ONLY `fileUpdates` (set `targetArtifact: "solution"`, `testFiles: []`, and OMIT `instructionMarkdown`).'
      : params.failure.recommendedTarget === 'tests'
        ? 'SCOPE: Repair ONLY `testFiles` (set `targetArtifact: "tests"`, `fileUpdates: []`, and OMIT `instructionMarkdown`).'
        : params.failure.recommendedTarget === 'instruction'
          ? 'SCOPE: Repair `instructionMarkdown` (must be >= 120 characters).'
          : 'SCOPE: Repair only the failing artifact(s); omit `instructionMarkdown` unless modifying instructions.'

  const response = await params.provider.complete({
    ...(params.model !== undefined ? { model: params.model } : {}),
    mode: params.mode,
    role: 'repair',
    ...(params.mode === 'balanced'
      ? {
        reasoningEffort:
          params.failure.category === 'patch_apply_failed' ||
            params.failure.category === 'lint_failure'
            ? ('low' as const)
            : ('medium' as const),
      }
      : {}),
    maxTokens: 32_768,
    allowReasoningFallback: true,
    retryPolicy: {
      ...STAGE_RETRY_POLICY,
      ...(params.maxAttempts !== undefined ? { maxAttempts: params.maxAttempts } : {}),
    },
    responseSchema: RepairPlanSpec,
    ...(params.signal !== undefined ? { signal: params.signal } : {}),
    system:
      `Diagnose and repair the failing Harbor task package. ${scopeInstruction} Preserve existing regression tests and avoid weakening feature assertions unless an assertion contradicts the specification. For existing TypeScript/JavaScript files with AST anchors, prefer action="ast_edits"; otherwise use action="patch_hunks" with verbatim oldText where newText differs from oldText.`,
    prompt: `Failure Category: ${params.failure.category}\nSummary: ${params.failure.summary}\nVerifier Excerpt:\n${params.failure.excerpt}\n\nInstruction:\n${params.requirements.instructionMarkdown.slice(0, 3_000)}\n\nCurrent Solution Updates:\n${params.currentImplementation.fileUpdates.map((u) => `${u.path} (${u.action}):\n${(u.content ?? JSON.stringify(u.hunks ?? u.astEdits)).slice(0, 6_000)}`).join('\n\n')}\n\nCurrent Tests:\n${params.currentTests.testFiles.map((t) => `${t.testFileName} -> ${t.repoRelativeDestinationPath}:\n${t.content.slice(0, 4_000)}`).join('\n\n')}\n\n${repairAnchorCatalogue ? `Discovered AST Source Anchors:\n${repairAnchorCatalogue}\n\n` : ''}Baseline Files:\n${baselineTarget}`,
  })

  if (!response.parsed) {
    throw new Error('Repair stage returned no parsed structured output.')
  }
  const parsed = response.parsed
  const needsInstruction = parsed.targetArtifact === 'instruction' || parsed.targetArtifact === 'both'
  if (needsInstruction && (!parsed.instructionMarkdown || parsed.instructionMarkdown.trim().length < 120)) {
    throw new Error('RepairPlan targeting instruction must provide instructionMarkdown (>= 120 chars).')
  }
  const cleaned: RepairPlan = {
    ...parsed,
    ...(needsInstruction && parsed.instructionMarkdown
      ? { instructionMarkdown: parsed.instructionMarkdown }
      : { instructionMarkdown: undefined }),
  }
  return { data: cleaned, response }
}
