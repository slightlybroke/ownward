import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { inspectRepository } from '../repo/repositoryIntelligence'
import { runBaselineBehavioralCheck, runVerifierPreflight } from './baselineVerifier'
import { verifyCandidateBaselineNovelty } from './novelty'
import { generateVerifiedPatchFromUpdates } from './packaging'

describe('Local Zod baseline historical failure diagnostics (integration)', () => {
  const repoRoot = resolve(__dirname, '../../../..')
  const zodBaseline = join(repoRoot, '.local/evaluation/worktrees/zod-baseline')
  const hasZodBaseline = existsSync(zodBaseline)

  it.skipIf(!hasZodBaseline)(
    'diagnoses all 5 historical failed fixtures and paused json-schema-openapi-metadata offline with 0 LLM calls',
    { timeout: 180_000 },
    async () => {
      const expectedCommit = 'e8e206fa33ac5fe7ce20a2beb12d57b1cb3df653'
      const snapshot = await inspectRepository({
        repositoryPath: zodBaseline,
        expectedCommit,
      })

      expect(snapshot.inventory?.supportedLocales).toContain('ja')
      expect(snapshot.inventory?.stringFormats).toContain('base64')
      expect(snapshot.inventory?.jsonSchemaCapabilities).toContain('target:openapi-3.0')

      const cpConsolidated = JSON.parse(
        await readFile(
          join(
            repoRoot,
            '.local/evaluation/generated/checkpoint-c-consolidated/checkpoints/checkpoint-c-consolidated/checkpoint-state.json',
          ),
          'utf8',
        ),
      )
      const cpStageA2 = JSON.parse(
        await readFile(
          join(
            repoRoot,
            '.local/evaluation/generated/checkpoint-c-stage-a2/checkpoints/checkpoint-c-stage-a2/checkpoint-state.json',
          ),
          'utf8',
        ),
      )
      const cpRecovery = JSON.parse(
        await readFile(
          join(
            repoRoot,
            '.local/evaluation/generated/checkpoint-c-recovery/checkpoints/checkpoint-c-flash/checkpoint-state.json',
          ),
          'utf8',
        ),
      )

      // 1. locale-japanese-support -> caught at Stage 3 (candidate eligibility)
      const jaCandidate = cpConsolidated.featureDiscovery.data.find(
        (c: { slug: string }) => c.slug === 'locale-japanese-support',
      )
      const jaNovelty = await verifyCandidateBaselineNovelty({ snapshot, candidate: jaCandidate })
      expect(jaNovelty.novel).toBe(false)

      // 2. base64-string-validation -> caught at Stage 3 & Stage 7 (nop_unexpected_pass)
      const b64Candidate = cpStageA2.featureDiscovery.data.find(
        (c: { slug: string }) => c.slug === 'base64-string-validation',
      )
      const b64Novelty = await verifyCandidateBaselineNovelty({
        snapshot,
        candidate: b64Candidate,
        requirements: cpStageA2.candidates['base64-string-validation'].requirements.data,
      })
      expect(b64Novelty.novel).toBe(false)

      const b64Baseline = await runBaselineBehavioralCheck({
        snapshot,
        tests: cpStageA2.candidates['base64-string-validation'].tests.data,
      })
      expect(b64Baseline.status).toBe('nop_unexpected_pass')

      // 3. json-schema-openapi-nullable -> caught at Stage 7 (nop_unexpected_pass) BEFORE reference_implementation
      const oasNullableBaseline = await runBaselineBehavioralCheck({
        snapshot,
        tests: cpConsolidated.candidates['json-schema-openapi-nullable'].tests.data,
      })
      expect(oasNullableBaseline.status).toBe('nop_unexpected_pass')
      expect(oasNullableBaseline.passedTests).toBeGreaterThan(0)

      // 4. numeric-clamp-check -> Stage 6 preflight catches z.number() on v4/core/index.ts
      const clampCandidate = cpRecovery.candidateSelection.data.find(
        (c: { slug: string }) => c.slug === 'numeric-clamp-check',
      )
      const clampPreflight = await runVerifierPreflight({
        snapshot,
        candidate: clampCandidate,
        requirements: cpRecovery.candidates['numeric-clamp-check'].requirements.data,
        tests: cpRecovery.candidates['numeric-clamp-check'].tests.data,
      })
      expect(clampPreflight.valid).toBe(false)
      expect(clampPreflight.errors.some((e) => e.includes('number'))).toBe(true)

      // 5. string-format-semver -> Stage 7 confirms missing behavior on baseline; Stage 8 patch fails on ungrounded anchor
      const semverBaseline = await runBaselineBehavioralCheck({
        snapshot,
        tests: cpConsolidated.candidates['string-format-semver'].tests.data,
      })
      expect(semverBaseline.status).toBe('missing_behavior_confirmed')
      await expect(
        generateVerifiedPatchFromUpdates({
          repositoryPath: zodBaseline,
          baseCommit: expectedCommit,
          fileUpdates: cpConsolidated.candidates['string-format-semver'].implementation.data.fileUpdates,
        }),
      ).rejects.toThrow(/Could not locate hunk oldText/)

      // 6. Paused candidate: json-schema-openapi-metadata -> fails Stage 6 preflight (_object not exported in v4/core/index.ts)
      const oasMetaCandidate = cpStageA2.featureDiscovery.data.find(
        (c: { slug: string }) => c.slug === 'json-schema-openapi-metadata',
      )
      const oasMetaPreflight = await runVerifierPreflight({
        snapshot,
        candidate: oasMetaCandidate,
        requirements: cpStageA2.candidates['json-schema-openapi-metadata'].requirements.data,
        tests: cpStageA2.candidates['json-schema-openapi-metadata'].tests.data,
      })
      expect(oasMetaPreflight.valid).toBe(false)
      expect(oasMetaPreflight.errors.some((e) => e.includes('_object'))).toBe(true)
    },
  )
})
