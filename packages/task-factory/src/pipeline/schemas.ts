import { createStructuredSpec } from '@ownward/core'
import * as z from 'zod'

export const TASK_FACTORY_PROMPT_VERSION = '2026-11-28.1'

export const CandidateFeatureSchema = z.object({
  slug: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{2,48}$/)
    .describe('Lowercase hyphenated slug for the Harbor task directory.'),
  title: z.string().min(8).max(200),
  category: z.string().min(3).max(60),
  rationale: z.string().min(20).max(2_500),
  targetFiles: z.array(z.string().min(3)).min(1).max(10),
  existingRelatedTestFiles: z.array(z.string().min(3)).min(1).max(10),
  absentFromBaselineConfirmation: z.string().min(10).max(1_500),
  estimatedDifficulty: z.enum(['medium', 'hard']),
})

export const CandidateDiscoverySchema = z.object({
  candidates: z.array(CandidateFeatureSchema).min(1).max(15),
})

export const FeatureRequirementsSchema = z.object({
  title: z.string().min(8).max(200),
  objective: z.string().min(20).max(2_000),
  requirements: z.array(z.string().min(10)).min(2).max(15),
  publicApiSurface: z.array(z.string().min(2)).min(1).max(15),
  edgeCases: z.array(z.string().min(8)).min(2).max(15),
  nonGoals: z.array(z.string().min(5)).max(10),
  instructionMarkdown: z.string().min(120).max(24_000),
})

export const GeneratedTestFileSchema = z.object({
  testFileName: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]*\.(test|spec)\.(ts|js|py)$/),
  repoRelativeDestinationPath: z.string().min(5).max(240),
  content: z.string().min(80).max(60_000),
})

export const IndependentTestsSchema = z.object({
  testFiles: z.array(GeneratedTestFileSchema).min(1).max(3),
  failToPassIdentifiers: z.array(z.string().min(3)).min(1).max(25),
  passToPassTestFiles: z.array(z.string().min(5)).min(1).max(12),
  coverageNotes: z.string().min(10).max(2_500),
})

export const PatchHunkSchema = z.object({
  oldText: z.string().min(5).max(20_000).describe('Exact verbatim snippet from the baseline file to replace.'),
  newText: z.string().min(1).max(30_000).describe('Replacement text to insert in place of oldText.'),
})

export const AstAnchorEditSchema = z.object({
  anchorId: z.string().min(3).max(200),
  operation: z.enum(['insert_before', 'insert_after', 'replace_span', 'remove_span']),
  expectedContentHash: z.string().min(16).optional(),
  code: z.string().max(30_000).optional(),
})

export const FileUpdateSchema = z.object({
  path: z.string().min(3).max(200),
  action: z.enum(['modify', 'create', 'patch_hunks', 'ast_edits']),
  content: z.string().min(1).max(80_000).optional(),
  hunks: z.array(PatchHunkSchema).min(1).max(12).optional(),
  astEdits: z.array(AstAnchorEditSchema).min(1).max(12).optional(),
})

export const ReferenceImplementationSchema = z.object({
  fileUpdates: z.array(FileUpdateSchema).min(1).max(10),
  summary: z.string().min(15).max(2_500),
})

export const CriticalReviewSchema = z.object({
  approved: z.boolean(),
  leaksSolutionDetailsToTestsOrInstruction: z.boolean(),
  contradictsRequirements: z.boolean(),
  issues: z.array(z.string().min(5)).max(15),
  summary: z.string().min(10).max(2_500),
})

export const RepairPlanSchema = z.object({
  diagnosis: z.string().min(15).max(2_500),
  targetArtifact: z.enum(['solution', 'tests', 'instruction', 'both']),
  fileUpdates: z.array(FileUpdateSchema).max(10),
  testFiles: z.array(GeneratedTestFileSchema).max(3),
  instructionMarkdown: z.string().max(24_000).optional(),
})

export type CandidateFeature = z.infer<typeof CandidateFeatureSchema>
export type FeatureRequirements = z.infer<typeof FeatureRequirementsSchema>
export type IndependentTestsPlan = z.infer<typeof IndependentTestsSchema>
export type ReferenceImplementationPlan = z.infer<typeof ReferenceImplementationSchema>
export type CriticalReviewResult = z.infer<typeof CriticalReviewSchema>
export type RepairPlan = z.infer<typeof RepairPlanSchema>

export const CandidateDiscoverySpec = createStructuredSpec(
  'CandidateDiscovery',
  CandidateDiscoverySchema,
)
export const FeatureRequirementsSpec = createStructuredSpec(
  'FeatureRequirements',
  FeatureRequirementsSchema,
)
export const IndependentTestsSpec = createStructuredSpec(
  'IndependentTests',
  IndependentTestsSchema,
)
export const ReferenceImplementationSpec = createStructuredSpec(
  'ReferenceImplementation',
  ReferenceImplementationSchema,
)
export const CriticalReviewSpec = createStructuredSpec(
  'CriticalReview',
  CriticalReviewSchema,
)
export const RepairPlanSpec = createStructuredSpec('RepairPlan', RepairPlanSchema)
