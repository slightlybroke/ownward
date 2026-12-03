import { describe, expect, it } from 'vitest'
import * as z from 'zod'
import {
  ExecutionBudgetTracker,
  NormalizedProviderError,
  createStructuredSpec,
  isTransientProviderFailureCode,
  parseAndValidateStructuredOutput,
  redactSensitiveText,
  resolveConfiguredModel,
  resolveStageReasoningEffort,
  type ModelCapabilityMetadata,
} from '../index'

function makeCap(overrides: Partial<ModelCapabilityMetadata> = {}): ModelCapabilityMetadata {
  return {
    id: 'models/gemini-4-hydrogen',
    normalizedId: 'gemini-4-hydrogen',
    providerId: 'gemini',
    displayName: 'Gemini 4 Hydrogen',
    lifecycleStatus: 'stable',
    supportedGenerationMethods: ['generateContent'],
    supportsText: true,
    supportsStructuredOutput: true,
    supportsToolCalling: true,
    supportsStreaming: true,
    audioCapabilities: { input: false, output: false, realtimeLive: false, transcription: false, tts: false },
    supportsThinking: true,
    supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
    pricingStatus: 'known',
    compatibility: { compatible: true, reasons: [] },
    ...overrides,
  }
}

describe('@ownward/core intelligence contracts', () => {
  it('enforces caller-side Zod constraints even on syntactically valid JSON', () => {
    const Schema = z.object({
      slug: z.string().regex(/^[a-z0-9-]+$/).min(4),
      count: z.number().int().positive(),
    })
    const spec = createStructuredSpec('Sample', Schema)
    const props = spec.jsonSchema['properties'] as Record<string, Record<string, unknown>>
    expect(props?.['slug']?.['pattern']).toBeUndefined()
    expect(props?.['slug']?.['minLength']).toBeUndefined()

    expect(parseAndValidateStructuredOutput('{"slug":"good-slug","count":3}', spec, 'gemini')).toEqual({
      slug: 'good-slug',
      count: 3,
    })

    // Valid JSON, invalid semantic bounds (provider JSON Schema subset may strip minLength/regex)
    expect(() => parseAndValidateStructuredOutput('{"slug":"bad","count":-1}', spec, 'gemini')).toThrowError(
      NormalizedProviderError,
    )
    expect(() => parseAndValidateStructuredOutput('{"slug":"unterminated', spec, 'gemini')).toThrowError(
      NormalizedProviderError,
    )
  })

  it('rejects unsupported reasoning effort unless fallback is explicitly enabled and surfaced', () => {
    const cap = makeCap({ supportedReasoningEfforts: ['low', 'medium', 'high'] })

    expect(() =>
      resolveStageReasoningEffort({
        requested: 'minimal',
        capabilities: cap,
        providerId: 'gemini',
        modelId: 'gemini-3.8-flash',
      }),
    ).toThrowError(NormalizedProviderError)

    const fallback = resolveStageReasoningEffort({
      requested: 'xhigh',
      capabilities: cap,
      providerId: 'gemini',
      modelId: 'gemini-3.8-flash',
      allowFallback: true,
    })
    expect(fallback.adjusted).toBe(true)
    expect(fallback.effective).toBe('high')
  })

  it('tracks budget limits and conservative reserve cost on cancelled/timed-out attempts', () => {
    const tracker = new ExecutionBudgetTracker({
      maxRequests: 2,
      maxEstimatedCostUsd: 0.25,
      uncertainAttemptReserveUsd: 0.12,
    })

    tracker.assertCanAttempt('gemini')
    tracker.recordAttempt({
      model: 'gemini-4-hydrogen',
      role: 'repository_discovery',
      outcome: 'timeout',
    })

    const snap1 = tracker.snapshot()
    expect(snap1.requestsUsed).toBe(1)
    expect(snap1.uncertainOutcomesCount).toBe(1)
    expect(snap1.estimatedCostUsd).toBe(0.12)

    tracker.recordAttempt({
      model: 'gemini-4-hydrogen',
      outcome: 'succeeded',
      usage: {
        promptTokens: 1000,
        completionTokens: 500,
        totalTokens: 1500,
        estimatedCostUsd: 0.15,
        pricingStatus: 'known',
      },
    })

    expect(() => tracker.assertCanAttempt('gemini')).toThrowError(NormalizedProviderError)
  })

  it('requires user confirmation before switching away from an unavailable configured model', () => {
    const resolution = resolveConfiguredModel({
      preference: {
        providerId: 'gemini',
        configuredModel: 'gemini-missing-model',
        mode: 'balanced',
      },
      recommendedModels: ['gemini-4-hydrogen', 'gemini-3.8-flash'],
      availableModels: [makeCap()],
    })

    expect(resolution.status).toBe('confirmation_required')
    if (resolution.status === 'confirmation_required') {
      expect(resolution.unavailableModel).toBe('gemini-missing-model')
      expect(resolution.compatibleAlternatives).toHaveLength(1)
    }
  })

  it('redacts query params, headers, and API keys from logs', () => {
    const raw = 'GET https://generativelanguage.googleapis.com?key=AIzaSyDummySecretValue123456 x-goog-api-key: AIzaSyOtherSecret987654321'
    const clean = redactSensitiveText(raw)
    expect(clean).not.toContain('AIzaSyDummySecretValue123456')
    expect(clean).not.toContain('AIzaSyOtherSecret987654321')
  })

  it('tracks cumulative historical accounting separately from explicit extension allowance and classifies transient codes', () => {
    const tracker = new ExecutionBudgetTracker({
      maxRequests: 10,
      maxEstimatedCostUsd: 1.5,
      priorAccounting: {
        historicalRequestsUsed: 11,
        historicalEstimatedCostUsd: 0.271381,
        allowanceExtensionNote: '+10 request extension on gemini-3.8-flash',
      },
    })

    tracker.assertCanAttempt('gemini')
    tracker.recordAttempt({
      model: 'gemini-3.8-flash',
      role: 'repository_discovery',
      outcome: 'succeeded',
      usage: {
        promptTokens: 2000,
        completionTokens: 500,
        totalTokens: 2500,
        estimatedCostUsd: 0.003375,
        pricingStatus: 'known',
      },
    })

    const snap = tracker.snapshot()
    expect(snap.requestsUsed).toBe(1)
    expect(snap.historicalRequestsUsed).toBe(11)
    expect(snap.cumulativeRequestsUsed).toBe(12)
    expect(snap.cumulativeEstimatedCostUsd).toBeCloseTo(0.274756, 6)
    expect(snap.allowanceExtensionNote).toContain('gemini-3.8-flash')

    expect(isTransientProviderFailureCode('provider_overloaded')).toBe(true)
    expect(isTransientProviderFailureCode('rate_limited')).toBe(true)
    expect(isTransientProviderFailureCode('budget_exceeded')).toBe(false)
    expect(isTransientProviderFailureCode('invalid_credentials')).toBe(false)

    // Worst-case pre-dispatch cost reserve must block calls that would breach ceiling
    const tightBudget = new ExecutionBudgetTracker({
      maxRequests: 5,
      maxEstimatedCostUsd: 0.2,
    })
    tightBudget.assertCanAttempt('gemini', { estimatedWorstCaseCostUsd: 0.15 })
    expect(() =>
      tightBudget.assertCanAttempt('gemini', { estimatedWorstCaseCostUsd: 0.25 }),
    ).toThrowError(NormalizedProviderError)
  })
})
