import { describe, expect, it } from 'vitest'
import type { RepositoryCapabilityInventory } from '../repo/repositoryIntelligence'
import { scoreCandidateEvidence, selectDiverseCandidates } from './diversity'
import type { CandidateFeature } from './schemas'

function makeCand(overrides: Partial<CandidateFeature> & { slug: string }): CandidateFeature {
  return {
    title: `Feature ${overrides.slug}`,
    category: 'General',
    rationale: 'General improvement.',
    targetFiles: ['src/a.ts'],
    existingRelatedTestFiles: ['src/a.test.ts'],
    absentFromBaselineConfirmation: 'Not found in baseline.',
    estimatedDifficulty: 'medium',
    ...overrides,
  }
}

describe('Evidence-prioritized candidate ranking', () => {
  it('ranks TODO > skipped test > documented unsupported > API gap > speculative', () => {
    const inventory: RepositoryCapabilityInventory = {
      exportedSymbols: [],
      exportedFunctionsAndClasses: [],
      validationChecks: [],
      stringFormats: [],
      supportedLocales: [],
      jsonSchemaCapabilities: [],
      transformations: [],
      explicitTodos: [{ file: 'src/todo.ts', line: 10, text: '// TODO: support uniqueItems' }],
      skippedTests: [{ file: 'src/skipped.test.ts', line: 5, text: 'test.skip("case", ...)' }],
      documentedUnsupported: [{ file: 'src/unsup.ts', line: 12, text: '// not supported yet' }],
    }
    const sourceFiles = new Set(['src/todo.ts', 'src/skipped.ts', 'src/unsup.ts', 'src/gap.ts', 'src/spec.ts'])

    const speculative = makeCand({ slug: 'speculative', category: 'CatA', targetFiles: ['src/spec.ts'] })
    const apiGap = makeCand({
      slug: 'api-gap',
      category: 'CatB',
      targetFiles: ['src/gap.ts'],
      absentFromBaselineConfirmation: 'Missing `gapHelper` at line 42.',
    })
    const unsupported = makeCand({ slug: 'unsupported', category: 'CatC', targetFiles: ['src/unsup.ts'] })
    const skipped = makeCand({
      slug: 'skipped',
      category: 'CatD',
      targetFiles: ['src/skipped.ts'],
      existingRelatedTestFiles: ['src/skipped.test.ts'],
    })
    const todo = makeCand({ slug: 'todo', category: 'CatE', targetFiles: ['src/todo.ts'] })

    const opts = { inventory, sourceFiles, remainingRequests: 6 }
    expect(scoreCandidateEvidence(todo, opts)).toBeGreaterThan(scoreCandidateEvidence(skipped, opts))
    expect(scoreCandidateEvidence(skipped, opts)).toBeGreaterThan(scoreCandidateEvidence(unsupported, opts))
    expect(scoreCandidateEvidence(unsupported, opts)).toBeGreaterThan(scoreCandidateEvidence(apiGap, opts))
    expect(scoreCandidateEvidence(apiGap, opts)).toBeGreaterThan(scoreCandidateEvidence(speculative, opts))

    const ranked = selectDiverseCandidates([speculative, apiGap, unsupported, skipped, todo], 5, new Set(), opts)
    expect(ranked.map((c) => c.slug)).toEqual(['todo', 'skipped', 'unsupported', 'api-gap', 'speculative'])
  })

  it('places TODO-grounded json-schema-unique-items ahead of speculative candidates under tight budget', () => {
    const mac = makeCand({
      slug: 'string-format-mac',
      category: 'String Checks',
      targetFiles: ['packages/zod/src/v4/core/regexes.ts', 'packages/zod/src/v4/core/checks.ts'],
    })
    const flatten = makeCand({
      slug: 'error-flatten-nested',
      category: 'Error Handling',
      targetFiles: ['packages/zod/src/v4/core/errors.ts', 'packages/zod/src/v4/classic/errors.ts'],
    })
    const uniqueItems = makeCand({
      slug: 'json-schema-unique-items',
      category: 'JSON Schema',
      targetFiles: ['packages/zod/src/v4/classic/from-json-schema.ts'],
      absentFromBaselineConfirmation:
        'The baseline codebase contains a TODO comment at line 534 in from-json-schema.ts explicitly stating uniqueItems is not supported.',
    })

    const ranked = selectDiverseCandidates([mac, flatten, uniqueItems], 3, new Set(), {
      remainingRequests: 6,
    })
    expect(ranked[0]?.slug).toBe('json-schema-unique-items')
  })
})
