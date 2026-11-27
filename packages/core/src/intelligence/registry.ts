import type { IntelligenceProvider } from './types'

/**
 * Intelligence provider registry.
 *
 * Maintains the set of available providers. Providers are registered at
 * application startup based on which credentials are configured. The registry
 * does not hold credentials â€” it holds provider instances which manage their
 * own credential retrieval.
 */
export class IntelligenceProviderRegistry {
  private readonly providers = new Map<string, IntelligenceProvider>()

  register(provider: IntelligenceProvider): void {
    this.providers.set(provider.id, provider)
  }

  get(id: string): IntelligenceProvider | undefined {
    return this.providers.get(id)
  }

  listConfigured(): readonly IntelligenceProvider[] {
    return Array.from(this.providers.values()).filter((p) => p.isConfigured())
  }

  listAll(): readonly IntelligenceProvider[] {
    return Array.from(this.providers.values())
  }
}
