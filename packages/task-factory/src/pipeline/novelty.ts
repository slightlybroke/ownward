import { readFile } from 'node:fs/promises'
import { resolveSafeRepoFile, type RepositorySnapshot } from '../repo/repositoryIntelligence'
import type { CandidateFeature, FeatureRequirements } from './schemas'

export interface NoveltyEvidenceMatch {
  readonly symbol: string
  readonly file: string
  readonly line: number
  readonly snippet: string
}

export interface NoveltyVerificationResult {
  readonly novel: boolean
  readonly checkedSymbols: readonly string[]
  readonly matchedSymbols: readonly NoveltyEvidenceMatch[]
  readonly reason: string
}

const GENERIC_TOKENS = new Set([
  'add',
  'and',
  'array',
  'arrays',
  'boolean',
  'build',
  'check',
  'checks',
  'class',
  'const',
  'core',
  'create',
  'default',
  'defined',
  'definition',
  'enable',
  'enabling',
  'enum',
  'error',
  'export',
  'exported',
  'exports',
  'feature',
  'file',
  'files',
  'for',
  'format',
  'from',
  'function',
  'helper',
  'helpers',
  'implement',
  'implementation',
  'in',
  'index',
  'input',
  'inputs',
  'interface',
  'into',
  'issue',
  'issues',
  'json',
  'message',
  'method',
  'methods',
  'mini',
  'mode',
  'new',
  'number',
  'numeric',
  'object',
  'of',
  'on',
  'optional',
  'options',
  'or',
  'output',
  'package',
  'packages',
  'params',
  'parse',
  'pattern',
  'public',
  'regex',
  'regexes',
  'regexp',
  'return',
  'returns',
  'schema',
  'schemas',
  'source',
  'src',
  'string',
  'strings',
  'support',
  'supports',
  'test',
  'tests',
  'the',
  'this',
  'to',
  'transformation',
  'type',
  'types',
  'unknown',
  'valid',
  'validate',
  'validation',
  'value',
  'values',
  'via',
  'void',
  'with',
  'z',
  'zod',
])

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function stripCommentsPreserveLines(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, '')
}

/**
 * Extracts proposed new API symbols and feature-identifying tokens from the
 * candidate metadata and formal requirements without relying on repo-specific assumptions.
 */
export function extractProposedFeatureSymbols(
  candidate: CandidateFeature,
  requirements?: FeatureRequirements,
): {
  readonly primarySubjectTokens: readonly string[]
  readonly candidateSymbols: readonly string[]
} {
  const subjectSet = new Set<string>()
  const symbolSet = new Set<string>()

  const addSubjectTokens = (text: string): void => {
    for (const raw of text.split(/[^A-Za-z0-9_$]+/)) {
      const lower = raw.toLowerCase()
      if (lower.length >= 4 && !GENERIC_TOKENS.has(lower)) {
        subjectSet.add(lower)
        symbolSet.add(raw)
      }
    }
  }

  addSubjectTokens(candidate.slug)
  addSubjectTokens(candidate.title)
  if (requirements) {
    addSubjectTokens(requirements.title)
    for (const entry of requirements.publicApiSurface) {
      for (const dotMatch of entry.matchAll(/\.([A-Za-z_$][A-Za-z0-9_$]{2,})\s*\(/g)) {
        const name = dotMatch[1]
        if (name && !GENERIC_TOKENS.has(name.toLowerCase())) {
          symbolSet.add(name)
        }
      }
      for (const declMatch of entry.matchAll(
        /\b(?:export\s+)?(?:const|function|interface|type|class)\s+([A-Za-z_$][A-Za-z0-9_$]{2,})\b/g,
      )) {
        const name = declMatch[1]
        if (name && !GENERIC_TOKENS.has(name.toLowerCase())) {
          symbolSet.add(name)
        }
      }
      for (const tickMatch of entry.matchAll(/`([^`]+)`/g)) {
        const inner = tickMatch[1] ?? ''
        for (const tok of inner.split(/[^A-Za-z0-9_$]+/)) {
          if (
            tok.length >= 4 &&
            !GENERIC_TOKENS.has(tok.toLowerCase()) &&
            !/\.(ts|js|py|json)$/.test(inner)
          ) {
            symbolSet.add(tok)
          }
        }
      }
    }
  }

  // Keep only symbols meaningfully tied to a subject token or starting with explicit prefixes
  const subjects = [...subjectSet]
  const filteredSymbols = [...symbolSet].filter((sym) => {
    const low = sym.toLowerCase()
    if (GENERIC_TOKENS.has(low)) return false
    if (sym.startsWith('$') || sym.startsWith('_')) return true
    return subjects.some((sub) => low === sub || low.includes(sub) || sub.includes(low))
  })

  return {
    primarySubjectTokens: subjects,
    candidateSymbols: filteredSymbols,
  }
}

/**
 * Deterministically inspects baseline source files (excluding tests and comments)
 * to determine whether proposed candidate symbols or methods are already implemented.
 */
export async function verifyCandidateBaselineNovelty(params: {
  readonly snapshot: RepositorySnapshot
  readonly candidate: CandidateFeature
  readonly requirements?: FeatureRequirements
}): Promise<NoveltyVerificationResult> {
  // Reject candidates whose proposed new file already exists in baseline sourceFiles
  const existingLocaleTarget = params.candidate.targetFiles.find(
    (tf) =>
      /\/locales\/[a-z]{2}(?:-[a-z]{2})?\.ts$/i.test(tf) &&
      params.snapshot.sourceFiles.some((sf) => sf.path === tf),
  )
  if (existingLocaleTarget) {
    return {
      novel: false,
      checkedSymbols: [existingLocaleTarget],
      matchedSymbols: [
        {
          symbol: existingLocaleTarget,
          file: existingLocaleTarget,
          line: 1,
          snippet: 'Locale file already exists in baseline.',
        },
      ],
      reason: `Candidate proposes locale "${existingLocaleTarget}" which is already present in the baseline.`,
    }
  }

  const { primarySubjectTokens, candidateSymbols } = extractProposedFeatureSymbols(
    params.candidate,
    params.requirements,
  )

  const inventory = params.snapshot.inventory
  if (inventory) {
    // 1. Check if candidate proposes a locale that already exists in supportedLocales
    const localeTarget = params.candidate.targetFiles.find((tf) =>
      /(?:^|\/)locales\/([a-z]{2}(?:-[a-z0-9]{2,4})?)\.(?:ts|js|py)$/i.test(tf),
    )
    if (localeTarget) {
      const m = localeTarget.match(/(?:^|\/)locales\/([a-z]{2}(?:-[a-z0-9]{2,4})?)\.(?:ts|js|py)$/i)
      const localeCode = m?.[1]
      if (localeCode && inventory.supportedLocales.includes(localeCode)) {
        return {
          novel: false,
          checkedSymbols: [localeCode],
          matchedSymbols: [
            {
              symbol: localeCode,
              file: localeTarget,
              line: 1,
              snippet: `Locale "${localeCode}" is already in supportedLocales.`,
            },
          ],
          reason: `Proposed locale "${localeCode}" already exists in baseline capability inventory.`,
        }
      }
    }

    // 2. Check if candidate proposes a string format already in inventory.stringFormats
    const formatSet = new Set(inventory.stringFormats.map((s) => s.toLowerCase()))
    const checkSet = new Set(inventory.validationChecks.map((s) => s.toLowerCase()))
    const exportSet = new Set(inventory.exportedSymbols.map((s) => s.toLowerCase()))

    const matchedInventorySymbols: NoveltyEvidenceMatch[] = []
    for (const sym of candidateSymbols) {
      const low = sym.toLowerCase()
      if (formatSet.has(low) && (checkSet.has(low) || checkSet.has(`_${low}`) || exportSet.has(low))) {
        matchedInventorySymbols.push({
          symbol: sym,
          file: 'repository-capability-inventory',
          line: 1,
          snippet: `Present in stringFormats and validationChecks/exportedSymbols`,
        })
      }
    }
    if (matchedInventorySymbols.length > 0) {
      return {
        novel: false,
        checkedSymbols: candidateSymbols,
        matchedSymbols: matchedInventorySymbols,
        reason: `Proposed capability (${matchedInventorySymbols.map((m) => m.symbol).join(', ')}) already exists in baseline capability inventory.`,
      }
    }
  }

  if (candidateSymbols.length === 0) {
    return {
      novel: true,
      checkedSymbols: [],
      matchedSymbols: [],
      reason: 'No concrete proposed symbol names extracted; proceeding cleanly.',
    }
  }

  // Scope scan to matching top-level package roots when targetFiles sit inside a monorepo package
  const prefixes = new Set(
    params.candidate.targetFiles
      .map((p) => {
        const parts = p.replace(/\\/g, '/').split('/')
        return parts.length >= 3 ? parts.slice(0, 3).join('/') + '/' : ''
      })
      .filter((p) => p.length > 0),
  )

  const candidateFiles = params.snapshot.sourceFiles.filter((f) => {
    if (f.sizeBytes > 250_000) return false
    if (prefixes.size === 0) return true
    return [...prefixes].some((pref) => f.path.startsWith(pref))
  })
  const filesToScan = (candidateFiles.length > 0 ? candidateFiles : params.snapshot.sourceFiles).slice(
    0,
    350,
  )

  const matchPatterns = candidateSymbols.map((sym) => ({
    sym,
    exportRegex: new RegExp(
      `\\bexport\\s+(?:async\\s+)?(?:const|let|function|class|interface|type|enum)\\s+${escapeRegExp(sym)}\\b`,
    ),
    methodRegex: new RegExp(
      `^\\s*(?:public\\s+|readonly\\s+|async\\s+)?${escapeRegExp(sym)}\\s*(?:<[^>]+>)?\\s*\\([^\\n]*\\)\\s*(?::|\\{|=>|;)`,
    ),
  }))

  const matches: NoveltyEvidenceMatch[] = []
  const matchedSymbolNames = new Set<string>()
  const matchedSubjectTokens = new Set<string>()

  for (const fileEntry of filesToScan) {
    const safePath = await resolveSafeRepoFile(params.snapshot.rootPath, fileEntry.path)
    if (!safePath) continue

    let rawContent: string
    try {
      rawContent = await readFile(safePath, 'utf8')
    } catch {
      continue
    }

    const strippedLines = stripCommentsPreserveLines(rawContent).split(/\r?\n/)
    for (let i = 0; i < strippedLines.length; i++) {
      const line = strippedLines[i]
      if (!line) continue
      for (const pat of matchPatterns) {
        if (pat.exportRegex.test(line) || pat.methodRegex.test(line)) {
          matchedSymbolNames.add(pat.sym)
          const symLower = pat.sym.toLowerCase()
          for (const sub of primarySubjectTokens) {
            if (symLower === sub || symLower.includes(sub)) {
              matchedSubjectTokens.add(sub)
            }
          }
          if (matches.length < 16) {
            matches.push({
              symbol: pat.sym,
              file: fileEntry.path,
              line: i + 1,
              snippet: line.trim().slice(0, 140),
            })
          }
        }
      }
    }
  }

  const subjectCoverage =
    primarySubjectTokens.length > 0 &&
    matchedSubjectTokens.size >= Math.min(primarySubjectTokens.length, 2) &&
    matchedSymbolNames.size >= 2
  const strongSingleMatch =
    primarySubjectTokens.length === 1 && matchedSymbolNames.size >= 2

  if (subjectCoverage || strongSingleMatch) {
    const summary = matches
      .slice(0, 6)
      .map((m) => `${m.symbol} (${m.file}:${m.line})`)
      .join('; ')
    return {
      novel: false,
      checkedSymbols: candidateSymbols,
      matchedSymbols: matches,
      reason: `Proposed capability already exists in baseline source at ${summary}.`,
    }
  }

  return {
    novel: true,
    checkedSymbols: candidateSymbols,
    matchedSymbols: matches,
    reason: 'Deterministic baseline scan confirmed proposed API symbols are absent from baseline.',
  }
}
