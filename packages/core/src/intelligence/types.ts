/**
 * Intelligence provider type contracts.
 *
 * These interfaces define how Ownward communicates with AI providers.
 * The abstractions are designed so that routing, token budgets, and
 * reasoning depth can vary without changing call sites.
 */

/** The three interaction modes that govern orchestration depth and cost. */
export type IntelligenceMode = 'quick' | 'balanced' | 'thorough'

export interface CompletionRequest {
  /** User-visible prompt sent to the model. */
  readonly prompt: string
  /** System instruction. Must NOT contain user repository contents verbatim. */
  readonly system?: string
  /** Maximum tokens to generate. Provider-specific limits apply. */
  readonly maxTokens?: number
  readonly mode: IntelligenceMode
  /** Caller-defined abort signal for cancellation. */
  readonly signal?: AbortSignal
}

export interface CompletionResponse {
  readonly content: string
  /** Provider-reported token counts, if available. */
  readonly usage?: {
    readonly promptTokens: number
    readonly completionTokens: number
  }
  readonly model: string
  readonly providerId: string
}

export interface IntelligenceProvider {
  /** Stable identifier for this provider, e.g. 'anthropic', 'gemini'. */
  readonly id: string
  /** Human-readable display name. */
  readonly displayName: string

  /** Returns true when credentials are present and appear valid. */
  isConfigured(): boolean

  /** Performs a single-turn completion. */
  complete(request: CompletionRequest): Promise<CompletionResponse>

  /** Returns a recommended model identifier for the given mode. */
  recommendedModel(mode: IntelligenceMode): string
}
