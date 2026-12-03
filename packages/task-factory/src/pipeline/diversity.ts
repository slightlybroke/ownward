import type { RepositoryCapabilityInventory } from '../repo/repositoryIntelligence'
import type { TaskDiversityReport } from '../types/task'
import type { CandidateFeature } from './schemas'

export interface CandidateSelectionOptions {
  readonly remainingRequests?: number
  readonly sourceFiles?: ReadonlySet<string>
  readonly deferredOrFailedSlugs?: ReadonlySet<string>
  readonly inventory?: RepositoryCapabilityInventory
}

/**
 * Computes a deterministic evidence-tier score so candidates backed by explicit
 * repository signals (TODOs, skipped tests, documented unsupported behavior, or
 * grounded API gaps) rank ahead of speculative suggestions.
 */
export function scoreCandidateEvidence(
  cand: CandidateFeature,
  options: CandidateSelectionOptions = {},
): number {
  const evidenceText = `${cand.rationale}\n${cand.absentFromBaselineConfirmation}`.toLowerCase()
  const targetSet = new Set(cand.targetFiles)
  const testSet = new Set(cand.existingRelatedTestFiles)
  const inv = options.inventory

  // 1. Explicit unsupported-functionality TODOs
  const hasTodoMatch =
    inv?.explicitTodos.some((t) => targetSet.has(t.file)) ||
    /\btodo\b|\bfixme\b/.test(evidenceText)
  if (hasTodoMatch) return 25

  // 2. Skipped tests indicating missing behavior
  const hasSkippedTestMatch =
    inv?.skippedTests.some((t) => testSet.has(t.file)) ||
    /\bskip(?:ped)?\s+test|\btest\.skip\b/.test(evidenceText)
  if (hasSkippedTestMatch) return 20

  // 3. Documented unsupported capabilities
  const hasUnsupportedMatch =
    inv?.documentedUnsupported.some((t) => targetSet.has(t.file)) ||
    /\b(?:not\s+supported|unsupported|not\s+implemented|not\s+yet\s+supported)\b/.test(evidenceText)
  if (hasUnsupportedMatch) return 18

  // 4. Evidence-grounded API gaps (grounded target files + concrete missing symbol/path citation)
  const allTargetsExist =
    options.sourceFiles !== undefined &&
    cand.targetFiles.length > 0 &&
    cand.targetFiles.every((f) => options.sourceFiles!.has(f))
  if (allTargetsExist && /(?:line\s+\d+|`[a-z0-9_$]+`|\.[a-z0-9_$]+\()/i.test(evidenceText)) {
    return 10
  }

  // 5. Speculative feature suggestions
  return 0
}

/**
 * Selects up to `limit` diverse candidates from discovered candidates,
 * penalizing overlapping target files, duplicate categories, ungrounded targets,
 * already-deferred defects, or oversized cross-module scope under tight budgets.
 */
export function selectDiverseCandidates(
  candidates: readonly CandidateFeature[],
  limit: number,
  excludeSlugs: ReadonlySet<string> = new Set(),
  options: CandidateSelectionOptions = {},
): CandidateFeature[] {
  const pool = candidates.filter((c) => !excludeSlugs.has(c.slug))
  const selected: CandidateFeature[] = []
  const usedCategories = new Set<string>()
  const usedFiles = new Set<string>()
  const tightBudget =
    options.remainingRequests !== undefined && options.remainingRequests <= 6

  const remaining = [...pool]
  while (selected.length < limit && remaining.length > 0) {
    let bestIdx = 0
    let bestScore = -Infinity

    for (let i = 0; i < remaining.length; i++) {
      const cand = remaining[i]
      if (!cand) continue
      let score = scoreCandidateEvidence(cand, options)
      if (!usedCategories.has(cand.category.toLowerCase())) score += 5
      const newFileCount = cand.targetFiles.filter((f) => !usedFiles.has(f)).length
      score += newFileCount * 2
      if (newFileCount === 0) score -= 4
      if (cand.estimatedDifficulty === 'hard') score += tightBudget ? -2 : 0.5

      if (options.deferredOrFailedSlugs?.has(cand.slug)) {
        score -= 25
      }
      if (options.sourceFiles) {
        const missingCount = cand.targetFiles.filter((f) => !options.sourceFiles!.has(f)).length
        score -= missingCount * 6
      }
      if (tightBudget) {
        if (cand.targetFiles.length <= 4) score += 3
        if (cand.targetFiles.length >= 5) score -= 3
      }

      if (score > bestScore) {
        bestScore = score
        bestIdx = i
      }
    }

    const chosen = remaining.splice(bestIdx, 1)[0]
    if (!chosen) break
    selected.push(chosen)
    usedCategories.add(chosen.category.toLowerCase())
    for (const file of chosen.targetFiles) {
      usedFiles.add(file)
    }
  }

  return selected
}

/**
 * Computes diversity metrics across accepted generated tasks.
 */
export function evaluateTaskDiversity(
  tasks: readonly {
    readonly category?: string
    readonly targetFiles?: readonly string[]
  }[],
): TaskDiversityReport {
  const categories = new Set<string>()
  const uniqueFiles = new Set<string>()
  let totalFileRefs = 0

  for (const t of tasks) {
    if (t.category) categories.add(t.category.toLowerCase())
    for (const f of t.targetFiles ?? []) {
      uniqueFiles.add(f)
      totalFileRefs += 1
    }
  }

  const overlapRatio =
    totalFileRefs > 0 ? Number((1 - uniqueFiles.size / totalFileRefs).toFixed(3)) : 0
  const notes: string[] = []
  if (tasks.length >= 2 && categories.size < 2) {
    notes.push('Accepted tasks share a single category; consider broader module coverage.')
  }

  return {
    totalAccepted: tasks.length,
    uniqueCategories: [...categories],
    targetFileOverlapRatio: overlapRatio,
    distinctModulesCovered: uniqueFiles.size,
    passed: tasks.length === 0 ? false : overlapRatio < 0.8,
    notes,
  }
}
