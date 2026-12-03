import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FinishReason as GeminiFinishReason } from '@google/genai'
import {
  ExecutionBudgetTracker,
  NormalizedProviderError,
  type StructuredSchemaSpec,
} from '@ownward/core'
import {
  GeminiProvider,
  extractRetryAfterMs,
  getGeminiPrivacyNotice,
  normalizeGeminiModelId,
  resolveGeminiCliCredential,
  type GeminiClientLike,
} from '../index'

const AnswerSpec: StructuredSchemaSpec<{ readonly answer: string }> = {
  name: 'AnswerSpec',
  jsonSchema: {
    type: 'object',
    properties: { answer: { type: 'string' } },
    required: ['answer'],
  },
  validate: (v: unknown) => {
    if (
      typeof v !== 'object' ||
      v === null ||
      typeof (v as Record<string, unknown>)['answer'] !== 'string' ||
      ((v as Record<string, unknown>)['answer'] as string).length < 3
    ) {
      throw new Error('Invalid answer payload')
    }
    return { answer: (v as Record<string, unknown>)['answer'] as string }
  },
}

const tempDirs: string[] = []
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

function makeMockClient(overrides: Partial<GeminiClientLike['models']> = {}): GeminiClientLike {
  async function* defaultModelPager() {
    yield {
      name: 'models/gemini-4-hydrogen',
      displayName: 'Gemini 4 Hydrogen',
      inputTokenLimit: 1_048_576,
      outputTokenLimit: 65_536,
      supportedActions: ['generateContent', 'streamGenerateContent'],
      thinking: true,
    }
    yield {
      name: 'models/gemini-3.8-flash-tts',
      displayName: 'Gemini 3.8 Flash TTS',
      supportedActions: ['generateContent'],
    }
    yield {
      name: 'models/gemini-experimental-future-9',
      displayName: 'Experimental Future 9',
      supportedActions: ['generateContent'],
    }
  }

  return {
    models: {
      list: async () => defaultModelPager(),
      get: async ({ model }) => ({ name: `models/${model}`, supportedActions: ['generateContent'] }),
      generateContent: async () =>
        ({
          candidates: [
            {
              finishReason: GeminiFinishReason.STOP,
              content: {
                parts: [
                  { thought: true, text: 'internal reasoning' },
                  { text: '{"answer":"ready"}' },
                ],
              },
            },
          ],
          usageMetadata: {
            promptTokenCount: 1000,
            cachedContentTokenCount: 400,
            candidatesTokenCount: 200,
            thoughtsTokenCount: 100,
            totalTokenCount: 1300,
          },
        }) as unknown as Awaited<ReturnType<GeminiClientLike['models']['generateContent']>>,
      generateContentStream: async () => {
        async function* gen() {
          yield {
            candidates: [{ content: { parts: [{ text: '{"answer":' }] } }],
          } as unknown as Awaited<ReturnType<GeminiClientLike['models']['generateContent']>>
          yield {
            candidates: [
              {
                finishReason: GeminiFinishReason.STOP,
                content: { parts: [{ text: '"streamed"}' }] },
              },
            ],
            usageMetadata: {
              promptTokenCount: 500,
              candidatesTokenCount: 100,
              totalTokenCount: 600,
            },
          } as unknown as Awaited<ReturnType<GeminiClientLike['models']['generateContent']>>
        }
        return gen()
      },
      ...overrides,
    },
  }
}

describe('GeminiProvider', () => {
  it('discovers paginated models cleanly and keeps undocumented pricing/capabilities unknown', async () => {
    const provider = new GeminiProvider({
      apiKey: 'AIzaTestKeyForUnitTestsOnly12345',
      clientFactory: () => makeMockClient(),
    })

    const models = await provider.listModels({ refresh: true })
    expect(models).toHaveLength(3)

    const hydrogen = models.find((m) => m.normalizedId === 'gemini-4-hydrogen')
    expect(hydrogen?.compatibility.compatible).toBe(true)
    expect(hydrogen?.pricingStatus).toBe('known')

    const tts = models.find((m) => m.normalizedId === 'gemini-3.8-flash-tts')
    expect(tts?.compatibility.compatible).toBe(false)

    const unknownModel = models.find((m) => m.normalizedId === 'gemini-experimental-future-9')
    expect(unknownModel?.pricingStatus).toBe('unknown')
    expect(unknownModel?.supportsStructuredOutput).toBe('unknown')
    expect(normalizeGeminiModelId('models/gemini-4-hydrogen')).toBe('gemini-4-hydrogen')
  })

  it('executes structured completion with budget tracking, zero hidden SDK retries, and thought-billed usage', async () => {
    const spy = vi.fn(makeMockClient().models.generateContent)
    const budget = new ExecutionBudgetTracker({ maxRequests: 3 })
    const provider = new GeminiProvider({
      apiKey: 'AIzaTestKeyForUnitTestsOnly12345',
      budgetTracker: budget,
      clientFactory: () => makeMockClient({ generateContent: spy }),
    })

    const res = await provider.complete({
      mode: 'balanced',
      role: 'requirements_generation',
      responseSchema: AnswerSpec,
      prompt: 'Respond with JSON',
    })

    expect(res.parsed).toEqual({ answer: 'ready' })
    expect(res.usage?.thinkingTokens).toBe(100)
    expect(res.usage?.pricingStatus).toBe('known')
    expect(res.usage?.estimatedCostUsd).toBeGreaterThan(0)
    expect(budget.snapshot().requestsUsed).toBe(1)

    // Verify SDK retries disabled & automaticContinuation disabled
    const passedConfig = spy.mock.calls[0]?.[0]?.config
    expect(passedConfig?.automaticContinuation).toBe(false)
    expect(passedConfig?.httpOptions?.retryOptions?.attempts).toBe(1)
  })

  it('rejects truncated MAX_TOKENS responses for structured generation without double-counting budget', async () => {
    const budget = new ExecutionBudgetTracker({ maxRequests: 3 })
    const provider = new GeminiProvider({
      apiKey: 'AIzaTestKeyForUnitTestsOnly12345',
      budgetTracker: budget,
      clientFactory: () =>
        makeMockClient({
          generateContent: async () =>
            ({
              candidates: [
                {
                  finishReason: GeminiFinishReason.MAX_TOKENS,
                  content: { parts: [{ text: '{"answer":"partial' }] },
                },
              ],
              usageMetadata: {
                promptTokenCount: 100,
                candidatesTokenCount: 50,
                totalTokenCount: 150,
              },
            }) as unknown as Awaited<ReturnType<GeminiClientLike['models']['generateContent']>>,
        }),
    })

    await expect(
      provider.complete({
        mode: 'quick',
        role: 'requirements_generation',
        responseSchema: AnswerSpec,
        prompt: 'test',
      }),
    ).rejects.toMatchObject({ code: 'output_truncated' })
    expect(budget.snapshot().requestsUsed).toBe(1)
  })

  it('normalizes HTTP errors cleanly without leaking credentials', async () => {
    const provider = new GeminiProvider({
      apiKey: 'AIzaSuperSecretValue1234567890',
      clientFactory: () =>
        makeMockClient({
          generateContent: async () => {
            const err = new Error('Request failed ?key=AIzaSuperSecretValue1234567890') as Error & {
              status: number
            }
            err.status = 401
            throw err
          },
        }),
    })

    try {
      await provider.complete({ mode: 'quick', prompt: 'hi' })
      expect.unreachable('expected throw')
    } catch (err) {
      expect(err).toBeInstanceOf(NormalizedProviderError)
      const norm = err as NormalizedProviderError
      expect(norm.code).toBe('invalid_credentials')
      expect(norm.retryable).toBe(false)
      expect(norm.message).not.toContain('AIzaSuperSecretValue1234567890')
    }
  })

  it('streams chunks and validates accumulated JSON output', async () => {
    const provider = new GeminiProvider({
      apiKey: 'AIzaTestKeyForUnitTestsOnly12345',
      clientFactory: () => makeMockClient(),
    })

    const deltas: string[] = []
    const res = await provider.completeStream(
      {
        mode: 'balanced',
        role: 'plain_language_explanation',
        responseSchema: AnswerSpec,
        prompt: 'stream',
      },
      (chunk) => {
        if (chunk.textDelta) deltas.push(chunk.textDelta)
      },
    )

    expect(deltas.join('')).toBe('{"answer":"streamed"}')
    expect(res.parsed).toEqual({ answer: 'streamed' })
  })

  it('resolves CLI credentials following strict precedence without exposing secret in status', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'ownward-cred-'))
    tempDirs.push(tmp)
    const dotEnvPath = join(tmp, '.env')
    await writeFile(dotEnvPath, 'GOOGLE_API_KEY=AIzaFromDotEnv9999\n', 'utf8')

    const fromEnv = resolveGeminiCliCredential({
      env: { GEMINI_API_KEY: 'AIzaPrimary1111', GOOGLE_API_KEY: 'AIzaSecondary2222' },
      loadLocalDotEnv: true,
      dotEnvPath,
    })
    expect(fromEnv.status.source).toBe('env:GEMINI_API_KEY')
    expect(fromEnv.status.maskedHint).toBe('••••1111')

    const fromDotEnv = resolveGeminiCliCredential({
      env: {},
      loadLocalDotEnv: true,
      dotEnvPath,
    })
    expect(fromDotEnv.status.source).toBe('dotenv:.local/.env')
    expect(fromDotEnv.status.maskedHint).toBe('••••9999')

    expect(getGeminiPrivacyNotice('unknown').summary).toContain('Not yet confirmed'.toLowerCase().replace('not yet confirmed', 'not yet confirmed'))
  })

  it('classifies HTTP 503 as provider_overloaded, parses Retry-After, uses jittered backoff, and never double-counts Zod failures', async () => {
    expect(extractRetryAfterMs({ response: { headers: { 'retry-after': '4' } } })).toBe(4_000)
    expect(extractRetryAfterMs(new Error('Quota limit hit. Please retry in 2.5s'))).toBe(2_500)

    let calls = 0
    const budget = new ExecutionBudgetTracker({ maxRequests: 5 })
    const provider = new GeminiProvider({
      apiKey: 'AIzaTestKeyForUnitTestsOnly12345',
      budgetTracker: budget,
      randomFn: () => 0.5,
      clientFactory: () =>
        makeMockClient({
          generateContent: async () => {
            calls += 1
            if (calls === 1) {
              const err = new Error('503 Service Unavailable. Please retry in 0.01s') as Error & {
                status: number
              }
              err.status = 503
              throw err
            }
            return {
              candidates: [
                {
                  finishReason: GeminiFinishReason.STOP,
                  content: { parts: [{ text: '{"answer":"x"}' }] },
                },
              ],
              usageMetadata: {
                promptTokenCount: 100,
                candidatesTokenCount: 20,
                totalTokenCount: 120,
              },
            } as unknown as Awaited<ReturnType<GeminiClientLike['models']['generateContent']>>
          },
        }),
    })

    // First attempt hits 503 (provider_overloaded), second attempt succeeds HTTP 200 but fails AnswerSpec Zod min-length (>=3)
    await expect(
      provider.complete({
        model: 'gemini-3.8-flash',
        mode: 'quick',
        role: 'requirements_generation',
        responseSchema: AnswerSpec,
        retryPolicy: { maxAttempts: 2, initialDelayMs: 5, maxDelayMs: 20 },
        prompt: 'test',
      }),
    ).rejects.toMatchObject({ code: 'invalid_structured_output' })

    expect(calls).toBe(2)
    // Exactly 2 real outbound attempts (1 HTTP 503 + 1 Zod rejection) — never 3!
    expect(budget.snapshot().requestsUsed).toBe(2)

    // Verify balanced mode clamps maxOutputTokens to model outputTokenLimit (65536 on gemini-3.8-flash)
    const capSpy = vi.fn(makeMockClient().models.generateContent)
    const capProvider = new GeminiProvider({
      apiKey: 'AIzaTestKeyForUnitTestsOnly12345',
      clientFactory: () => makeMockClient({ generateContent: capSpy }),
    })
    await capProvider.complete({
      model: 'gemini-3.8-flash',
      mode: 'balanced',
      role: 'test_generation',
      responseSchema: AnswerSpec,
      prompt: 'test',
    })
    expect(capSpy.mock.calls[0]?.[0]?.config?.maxOutputTokens).toBe(65_536)

    const overloadBudget = new ExecutionBudgetTracker({ maxRequests: 5 })
    const overloadedProvider = new GeminiProvider({
      apiKey: 'AIzaTestKeyForUnitTestsOnly12345',
      budgetTracker: overloadBudget,
      clientFactory: () =>
        makeMockClient({
          generateContent: async () => {
            const err = new Error('UNAVAILABLE') as Error & { status: number }
            err.status = 503
            throw err
          },
        }),
    })
    await expect(
      overloadedProvider.complete({
        model: 'gemini-3.8-flash',
        mode: 'quick',
        retryPolicy: { maxAttempts: 1, initialDelayMs: 5, maxDelayMs: 5 },
        prompt: 'test',
      }),
    ).rejects.toMatchObject({ code: 'provider_overloaded', retryable: true })
  })
})
