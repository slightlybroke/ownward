import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  captureAndVerifyWorkspaceChanges,
  createIsolatedAgentWorkspace,
  type AgentExecutionResult,
  type CodingAgentAdapter,
} from '@ownward/agents'
import type { DurableCampaignLedgerHandle } from '@ownward/core'
import type { RepositorySnapshot } from '../repo/repositoryIntelligence'
import { resolveGroundedRegressionTests } from './packaging'
import type {
  CandidateFeature,
  FeatureRequirements,
  IndependentTestsPlan,
  ReferenceImplementationPlan,
} from './schemas'

export interface AgentRoleOutcome<T> {
  readonly data: T
  readonly agentResult: AgentExecutionResult
  readonly changedFiles: readonly string[]
  readonly patch: string
}

function mapAgentOutcomeState(
  res: AgentExecutionResult,
): 'completed' | 'failed' | 'timeout' | 'cancelled' | 'turn_limit_exceeded' {
  switch (res.status) {
    case 'succeeded':
      return 'completed'
    case 'timeout':
      return 'timeout'
    case 'cancelled':
      return 'cancelled'
    case 'turn_limit_exceeded':
      return 'turn_limit_exceeded'
    default:
      return 'failed'
  }
}

export async function runAgentDiscoveryRole(params: {
  readonly agent: CodingAgentAdapter
  readonly ledger: DurableCampaignLedgerHandle
  readonly runId: string
  readonly snapshot: RepositorySnapshot
  readonly desiredCount: number
  readonly excludedCandidateSlugs?: readonly string[]
  readonly model?: string
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
}): Promise<{ readonly data: CandidateFeature[]; readonly agentResult: AgentExecutionResult }> {
  const discovery = await params.agent.discover()
  const { sessionReservationId } = await params.ledger.reserveAgentSession({
    agentId: params.agent.id,
    ...(discovery.version !== undefined ? { agentVersion: discovery.version } : {}),
    role: 'diagnostic_readonly',
    runId: params.runId,
    ...(params.model !== undefined ? { model: params.model } : {}),
  })

  const prompt = [
    `Discover ${Math.max(params.desiredCount + 2, 5)} diverse missing feature candidates in "${params.snapshot.rootPath}" (${params.snapshot.actualCommit}).`,
    `Excluded slugs (do NOT propose these or SemVer): ${(params.excludedCandidateSlugs ?? []).join(', ')}`,
    'Do NOT run any shell or terminal commands.',
    '',
    'Return ONLY a JSON object with key "candidates": array of objects with:',
    '- "slug": string (kebab-case)',
    '- "title": string',
    '- "category": string',
    '- "rationale": string',
    '- "targetFiles": string[]',
    '- "existingRelatedTestFiles": string[]',
    '- "absentFromBaselineConfirmation": string',
    '- "estimatedDifficulty": "easy" | "medium" | "hard"',
  ].join('\n')

  const agentResult = await params.agent.execute({
    role: 'diagnostic_readonly',
    prompt,
    workingDir: params.snapshot.rootPath,
    ...(params.model !== undefined ? { model: params.model } : {}),
    ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
    readOnly: true,
    approvalMode: 'plan',
    jsonSchema: JSON.stringify({
      type: 'object',
      properties: {
        candidates: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              slug: { type: 'string' },
              title: { type: 'string' },
              category: { type: 'string' },
              rationale: { type: 'string' },
              targetFiles: { type: 'array', items: { type: 'string' } },
              existingRelatedTestFiles: { type: 'array', items: { type: 'string' } },
              absentFromBaselineConfirmation: { type: 'string' },
              estimatedDifficulty: { type: 'string', enum: ['easy', 'medium', 'hard'] },
            },
            required: [
              'slug',
              'title',
              'category',
              'rationale',
              'targetFiles',
              'existingRelatedTestFiles',
              'absentFromBaselineConfirmation',
              'estimatedDifficulty',
            ],
          },
        },
      },
      required: ['candidates'],
    }),
    ...(params.signal !== undefined ? { signal: params.signal } : {}),
  })

  await params.ledger.reconcileAgentSession({
    sessionReservationId,
    outcome: mapAgentOutcomeState(agentResult),
    reportedModels: [...agentResult.reportedModels],
    pricingStatus: agentResult.usage.pricingStatus,
  })

  if (agentResult.status !== 'succeeded') {
    throw new Error(
      `Coding agent "${params.agent.id}" failed during feature_discovery: ${agentResult.error?.message ?? agentResult.summaryText}`,
    )
  }

  const raw = agentResult.summaryText.trim()
  const jsonMatch = raw.match(/\{[\s\S]*\}/)
  if (!jsonMatch) {
    throw new Error(`Coding agent "${params.agent.id}" did not return valid JSON for feature_discovery: ${raw.slice(0, 300)}`)
  }
  const parsed = JSON.parse(jsonMatch[0]) as { candidates: CandidateFeature[] }
  return { data: parsed.candidates, agentResult }
}

export async function runAgentRequirementsRole(params: {
  readonly agent: CodingAgentAdapter
  readonly ledger: DurableCampaignLedgerHandle
  readonly runId: string
  readonly snapshot: RepositorySnapshot
  readonly candidate: CandidateFeature
  readonly model?: string
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
}): Promise<{ readonly data: FeatureRequirements; readonly agentResult: AgentExecutionResult }> {
  const discovery = await params.agent.discover()
  const { sessionReservationId } = await params.ledger.reserveAgentSession({
    agentId: params.agent.id,
    ...(discovery.version !== undefined ? { agentVersion: discovery.version } : {}),
    role: 'diagnostic_readonly',
    runId: params.runId,
    ...(params.model !== undefined ? { model: params.model } : {}),
  })

  const prompt = [
    `Define formal requirements for a new feature in "${params.snapshot.rootPath}" (${params.snapshot.actualCommit}).`,
    `Candidate: ${params.candidate.title} (${params.candidate.slug})`,
    `Category: ${params.candidate.category}`,
    `Rationale: ${params.candidate.rationale}`,
    `Target files: ${params.candidate.targetFiles.join(', ')}`,
    'Do NOT run any shell or terminal commands.',
    '',
    'Return ONLY a single JSON object (no markdown fences) with keys:',
    '- "title": string',
    '- "instructionMarkdown": string (concise, unambiguous specification for an engineer)',
    '- "targetFiles": string[]',
    '- "acceptanceCriteria": string[]',
    '- "publicApiSurface": string[] (new exported symbol/method names)',
  ].join('\n')

  const agentResult = await params.agent.execute({
    role: 'diagnostic_readonly',
    prompt,
    workingDir: params.snapshot.rootPath,
    ...(params.model !== undefined ? { model: params.model } : {}),
    ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
    readOnly: true,
    approvalMode: 'plan',
    jsonSchema: JSON.stringify({
      type: 'object',
      properties: {
        title: { type: 'string' },
        instructionMarkdown: { type: 'string' },
        targetFiles: { type: 'array', items: { type: 'string' } },
        acceptanceCriteria: { type: 'array', items: { type: 'string' } },
        publicApiSurface: { type: 'array', items: { type: 'string' } },
      },
      required: ['title', 'instructionMarkdown', 'targetFiles', 'acceptanceCriteria', 'publicApiSurface'],
    }),
    ...(params.signal !== undefined ? { signal: params.signal } : {}),
  })

  await params.ledger.reconcileAgentSession({
    sessionReservationId,
    outcome: mapAgentOutcomeState(agentResult),
    reportedModels: [...agentResult.reportedModels],
    pricingStatus: agentResult.usage.pricingStatus,
  })

  if (agentResult.status !== 'succeeded') {
    throw new Error(
      `Coding agent "${params.agent.id}" failed during requirements_generation: ${agentResult.error?.message ?? agentResult.summaryText}`,
    )
  }

  const raw = agentResult.summaryText.trim()
  const jsonMatch = raw.match(/\{[\s\S]*\}/)
  if (!jsonMatch) {
    throw new Error(`Coding agent "${params.agent.id}" did not return valid JSON for requirements_generation: ${raw.slice(0, 300)}`)
  }
  const parsed = JSON.parse(jsonMatch[0]) as FeatureRequirements
  return { data: parsed, agentResult }
}

/**
 * Executes the isolated `test_authoring` coding-agent role.
 * The agent reads only baseline source + requirements + sample tests, can modify ONLY
 * designated feature test files, and cannot see or touch reference solutions.
 */
export async function runAgentTestAuthoringRole(params: {
  readonly agent: CodingAgentAdapter
  readonly ledger: DurableCampaignLedgerHandle
  readonly runId: string
  readonly snapshot: RepositorySnapshot
  readonly candidate: CandidateFeature
  readonly requirements: FeatureRequirements
  readonly model?: string
  readonly maxTurns?: number
  readonly timeoutMs?: number
  readonly failureFeedback?: string
  readonly signal?: AbortSignal
}): Promise<AgentRoleOutcome<IndependentTestsPlan>> {
  const discovery = await params.agent.discover()
  const { sessionReservationId } = await params.ledger.reserveAgentSession({
    agentId: params.agent.id,
    ...(discovery.version !== undefined ? { agentVersion: discovery.version } : {}),
    role: 'test_authoring',
    runId: params.runId,
    ...(params.model !== undefined ? { model: params.model } : {}),
    ...(params.maxTurns !== undefined ? { maxTurns: params.maxTurns } : {}),
  })

  const workspace = await createIsolatedAgentWorkspace({
    mode: 'git-worktree-process',
    baselineRepoPath: params.snapshot.rootPath,
    baseCommit: params.snapshot.actualCommit,
    scope: { role: 'test_authoring' },
    allowNetwork: true,
    ...(params.maxTurns !== undefined ? { maxSessionTurns: params.maxTurns } : {}),
  })

  let agentResult: AgentExecutionResult | undefined
  try {
    const prompt = [
      `You are authoring ONLY independent black-box feature verification tests in "${workspace.workspaceDir}".`,
      `Task: ${params.requirements.title} (${params.candidate.slug})`,
      '',
      'Rules:',
      '- Do NOT run any shell or terminal commands; edit the source file(s) directly.',
      '- Inspect the real repository files, package entrypoints, and existing test conventions before creating test file(s).',
      '- Create a NEW standalone test file (do NOT modify existing test files) containing ONLY tests for the new missing feature, so that 0 tests pass on baseline.',
      '- Verify exact public API imports from the intended test directory (for Zod v4 classic tests use `../index.js`, never `v4/core/index.js` when calling `z.number()` / `z.bigint()` / `z.clamp()`).',
      '- Do NOT run any shell or terminal commands; write the test file(s) directly.',
      ...(params.failureFeedback
        ? ['', `Previous verifier defect to resolve:\n${params.failureFeedback}`]
        : []),
      '',
      'Related existing test files:',
      ...params.candidate.existingRelatedTestFiles.map((f) => `- ${f}`),
      '',
      'Formal Requirements:',
      params.requirements.instructionMarkdown,
    ].join('\n')

    agentResult = await params.agent.execute({
      role: 'test_authoring',
      prompt,
      workingDir: workspace.workspaceDir,
      ...(params.model !== undefined ? { model: params.model } : {}),
      ...(params.maxTurns !== undefined ? { maxTurns: params.maxTurns } : {}),
      timeoutMs: params.timeoutMs ?? 240_000,
      approvalMode: 'auto_edit',
      ...(params.signal !== undefined ? { signal: params.signal } : {}),
    })

    if (agentResult.status !== 'succeeded') {
      throw new Error(
        agentResult.error?.message ?? `Test-authoring agent failed with status "${agentResult.status}".`,
      )
    }

    const captured = await captureAndVerifyWorkspaceChanges(workspace)
    if (!captured.valid) {
      throw new Error(
        `Test-authoring agent workspace capture rejected: ${captured.violations.join('; ')}`,
      )
    }

    const generatedTestFiles = await Promise.all(
      [...captured.createdFiles, ...captured.modifiedFiles].map(async (rel) => ({
        testFileName: basename(rel),
        repoRelativeDestinationPath: rel,
        content: await readFile(join(workspace.workspaceDir, rel), 'utf8'),
      })),
    )

    const groundedReg = resolveGroundedRegressionTests(
      params.candidate.existingRelatedTestFiles,
      params.candidate.existingRelatedTestFiles,
      params.snapshot,
      [params.candidate.slug, ...params.candidate.targetFiles],
    )

    const plan: IndependentTestsPlan = {
      testFiles: generatedTestFiles,
      failToPassIdentifiers: generatedTestFiles.map((t) => t.testFileName),
      passToPassTestFiles: groundedReg,
      coverageNotes: `Authored independently by ${params.agent.id} (${agentResult.sessionId ?? 'session'}) touching ${captured.changedFiles.join(', ')}.`,
    }

    return {
      data: plan,
      agentResult,
      changedFiles: captured.changedFiles,
      patch: captured.patch,
    }
  } finally {
    await workspace.cleanup()
    if (agentResult) {
      await params.ledger.reconcileAgentSession({
        sessionReservationId,
        outcome: mapAgentOutcomeState(agentResult),
        ...(agentResult.sessionId !== undefined ? { agentSessionId: agentResult.sessionId } : {}),
        durationMs: agentResult.durationMs,
        ...(agentResult.usage.reportedModelRequests !== undefined
          ? { reportedModelRequests: agentResult.usage.reportedModelRequests }
          : {}),
        ...(agentResult.usage.totalTokens !== undefined
          ? { reportedTotalTokens: agentResult.usage.totalTokens }
          : {}),
        reportedModels: agentResult.reportedModels,
        pricingStatus: agentResult.usage.pricingStatus,
        ...(agentResult.usage.estimatedCostUsd !== undefined
          ? { estimatedCostUsd: agentResult.usage.estimatedCostUsd }
          : {}),
      })
    } else {
      await params.ledger.reconcileAgentSession({
        sessionReservationId,
        outcome: 'failed',
        pricingStatus: 'unknown',
      })
    }
  }
}

/**
 * Executes the isolated `reference_implementation` coding-agent role in a separate
 * disposable workspace with zero access to hidden verifier tests or Ownward ledgers.
 */
export async function runAgentReferenceImplementationRole(params: {
  readonly agent: CodingAgentAdapter
  readonly ledger: DurableCampaignLedgerHandle
  readonly runId: string
  readonly snapshot: RepositorySnapshot
  readonly candidate: CandidateFeature
  readonly requirements: FeatureRequirements
  readonly blockedVerifierPaths: readonly string[]
  readonly model?: string
  readonly maxTurns?: number
  readonly timeoutMs?: number
  readonly failureFeedback?: string
  readonly signal?: AbortSignal
}): Promise<AgentRoleOutcome<ReferenceImplementationPlan>> {
  const discovery = await params.agent.discover()
  const { sessionReservationId } = await params.ledger.reserveAgentSession({
    agentId: params.agent.id,
    ...(discovery.version !== undefined ? { agentVersion: discovery.version } : {}),
    role: 'reference_implementation',
    runId: params.runId,
    ...(params.model !== undefined ? { model: params.model } : {}),
    ...(params.maxTurns !== undefined ? { maxTurns: params.maxTurns } : {}),
  })

  const workspace = await createIsolatedAgentWorkspace({
    mode: 'git-worktree-process',
    baselineRepoPath: params.snapshot.rootPath,
    baseCommit: params.snapshot.actualCommit,
    scope: {
      role: 'reference_implementation',
      blockedPaths: params.blockedVerifierPaths,
    },
    allowNetwork: true,
    ...(params.maxTurns !== undefined ? { maxSessionTurns: params.maxTurns } : {}),
  })

  let agentResult: AgentExecutionResult | undefined
  try {
    const prompt = [
      `You are implementing a feature in an isolated baseline checkout at "${workspace.workspaceDir}".`,
      `Feature: ${params.requirements.title} (${params.candidate.slug})`,
      '',
      'Rules:',
      '- Do NOT run any shell or terminal commands; edit the source file(s) directly.',
      '- Edit ONLY non-test implementation source files.',
      '- Do NOT create or modify any test files, verifier scripts, or configuration files.',
      '- Inspect actual target files and re-exports before making minimal, coherent edits matching repository conventions.',
      ...(params.failureFeedback
        ? ['', `Previous build/oracle diagnostic failure to resolve:\n${params.failureFeedback}`]
        : []),
      '',
      'Candidate Target Files Hint:',
      ...params.candidate.targetFiles.map((f) => `- ${f}`),
      '',
      'Approved Feature Requirements:',
      params.requirements.instructionMarkdown,
    ].join('\n')

    agentResult = await params.agent.execute({
      role: 'reference_implementation',
      prompt,
      workingDir: workspace.workspaceDir,
      ...(params.model !== undefined ? { model: params.model } : {}),
      ...(params.maxTurns !== undefined ? { maxTurns: params.maxTurns } : {}),
      timeoutMs: params.timeoutMs ?? 300_000,
      approvalMode: 'auto_edit',
      ...(params.signal !== undefined ? { signal: params.signal } : {}),
    })

    if (agentResult.status !== 'succeeded') {
      throw new Error(
        agentResult.error?.message ??
          `Reference-implementation agent failed with status "${agentResult.status}".`,
      )
    }

    const captured = await captureAndVerifyWorkspaceChanges(workspace)
    if (!captured.valid) {
      throw new Error(
        `Reference-implementation agent workspace capture rejected: ${captured.violations.join('; ')}`,
      )
    }

    const fileUpdates = await Promise.all(
      [...captured.createdFiles, ...captured.modifiedFiles].map(async (rel) => ({
        path: rel,
        action: captured.createdFiles.includes(rel) ? ('create' as const) : ('modify' as const),
        content: await readFile(join(workspace.workspaceDir, rel), 'utf8'),
      })),
    )

    return {
      data: {
        fileUpdates,
        summary: `Applied via ${params.agent.id} (${agentResult.sessionId ?? 'session'}) across ${captured.changedFiles.join(', ')}.`,
      },
      agentResult,
      changedFiles: captured.changedFiles,
      patch: captured.patch,
    }
  } finally {
    await workspace.cleanup()
    if (agentResult) {
      await params.ledger.reconcileAgentSession({
        sessionReservationId,
        outcome: mapAgentOutcomeState(agentResult),
        ...(agentResult.sessionId !== undefined ? { agentSessionId: agentResult.sessionId } : {}),
        durationMs: agentResult.durationMs,
        ...(agentResult.usage.reportedModelRequests !== undefined
          ? { reportedModelRequests: agentResult.usage.reportedModelRequests }
          : {}),
        ...(agentResult.usage.totalTokens !== undefined
          ? { reportedTotalTokens: agentResult.usage.totalTokens }
          : {}),
        reportedModels: agentResult.reportedModels,
        pricingStatus: agentResult.usage.pricingStatus,
        ...(agentResult.usage.estimatedCostUsd !== undefined
          ? { estimatedCostUsd: agentResult.usage.estimatedCostUsd }
          : {}),
      })
    } else {
      await params.ledger.reconcileAgentSession({
        sessionReservationId,
        outcome: 'failed',
        pricingStatus: 'unknown',
      })
    }
  }
}
