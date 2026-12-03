import { describe, expect, it } from 'vitest'
import { IntelligenceProviderRegistry } from './registry'
import type { CompletionRequest, CompletionResponse, IntelligenceMode, IntelligenceProvider } from './types'

function makeProvider(id: string, configured: boolean): IntelligenceProvider {
  return {
    id,
    displayName: id,
    isConfigured: () => configured,
    recommendedModel: (_mode: IntelligenceMode) => 'test-model',
    complete: async <T = unknown>(_req: CompletionRequest<T>): Promise<CompletionResponse<T>> => ({
      content: 'ok',
      model: 'test-model',
      providerId: id,
      finishReason: 'stop',
      attempts: 1,
      durationMs: 1,
    }),
  }
}

describe('IntelligenceProviderRegistry', () => {
  it('registers and filters configured providers', () => {
    const registry = new IntelligenceProviderRegistry()
    registry.register(makeProvider('anthropic', true))
    registry.register(makeProvider('gemini', false))

    expect(registry.listAll().map((p) => p.id)).toEqual(['anthropic', 'gemini'])
    expect(registry.listConfigured().map((p) => p.id)).toEqual(['anthropic'])
    expect(registry.get('anthropic')?.displayName).toBe('anthropic')
  })
})
