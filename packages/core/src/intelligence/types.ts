/**
 * Provider-agnostic intelligence & routing domain contracts.
 *
 * Zero provider SDK types (e.g. Google GenAI, Anthropic, OpenAI) may appear
 * in this module. All provider adapters normalize into these interfaces.
 */

export type IntelligenceMode = 'quick' | 'balanced' | 'thorough'

export type ReasoningEffort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh'

export type WorkloadRole =
  | 'business_conversation'
  | 'repository_discovery'
  | 'feature_planning'
  | 'requirements_generation'
  | 'test_generation'
  | 'reference_implementation'
  | 'critical_review'
  | 'repair'
  | 'plain_language_explanation'
  | 'deployment_guidance'

export type FinishReason =
  | 'stop'
  | 'length'
  | 'safety'
  | 'tool_calls'
  | 'recitation'
  | 'malformed_output'
  | 'aborted'
  | 'timeout'
  | 'unknown'

export type ModelLifecycleStatus = 'stable' | 'preview' | 'deprecated' | 'retired' | 'unknown'

export type ProviderErrorCode =
  | 'invalid_credentials'
  | 'unauthorized_model'
  | 'model_retired'
  | 'rate_limited'
  | 'quota_exhausted'
  | 'provider_overloaded'
  | 'transient_provider_error'
  | 'invalid_request'
  | 'invalid_structured_output'
  | 'safety_blocked'
  | 'context_limit_exceeded'
  | 'output_truncated'
  | 'cancelled'
  | 'timeout'
  | 'unknown_billing_outcome'
  | 'budget_exceeded'
  | 'provider_error'

export function isTransientProviderFailureCode(code: ProviderErrorCode): boolean {
  return (
    code === 'provider_overloaded' ||
    code === 'transient_provider_error' ||
    code === 'rate_limited' ||
    code === 'timeout'
  )
}

export class NormalizedProviderError extends Error {
  readonly code: ProviderErrorCode
  readonly providerId: string
  readonly retryable: boolean
  readonly httpStatus?: number
  readonly retryAfterMs?: number
  readonly uncertainBilling: boolean

  constructor(params: {
    code: ProviderErrorCode
    message: string
    providerId: string
    retryable: boolean
    httpStatus?: number
    retryAfterMs?: number
    uncertainBilling?: boolean
    cause?: unknown
  }) {
    super(params.message, params.cause !== undefined ? { cause: params.cause } : undefined)
    this.name = 'NormalizedProviderError'
    this.code = params.code
    this.providerId = params.providerId
    this.retryable = params.retryable
    if (params.httpStatus !== undefined) {
      this.httpStatus = params.httpStatus
    }
    if (params.retryAfterMs !== undefined) {
      this.retryAfterMs = params.retryAfterMs
    }
    this.uncertainBilling = params.uncertainBilling ?? false
  }
}

export interface ToolDefinition {
  readonly name: string
  readonly description: string
  readonly parametersJsonSchema: Record<string, unknown>
}

export interface ToolCall {
  readonly id?: string
  readonly name: string
  readonly arguments: Record<string, unknown>
  /** Provider-owned opaque state (such as reasoning signatures) required for multi-turn continuation. */
  readonly opaqueMetadata?: Record<string, unknown>
}

export interface StructuredSchemaSpec<T = unknown> {
  readonly name: string
  readonly jsonSchema: Record<string, unknown>
  /** Caller-owned runtime validation (e.g., Zod schema parse) enforcing constraints stripped by providers. */
  readonly validate?: (value: unknown) => T
}

export interface RetryPolicy {
  readonly maxAttempts: number
  readonly initialDelayMs: number
  readonly maxDelayMs: number
}

export interface UsageTelemetry {
  readonly promptTokens: number
  readonly cachedInputTokens?: number
  readonly completionTokens: number
  readonly thinkingTokens?: number
  readonly toolUsePromptTokens?: number
  readonly totalTokens: number
  readonly estimatedCostUsd?: number
  readonly pricingStatus: 'known' | 'unknown'
  /** True when timeout/cancellation occurred and provider-side billing is uncertain. */
  readonly isConservativeEstimate?: boolean
}

export interface ModelPricingTier {
  readonly inputPer1MUsd?: number
  readonly outputPer1MUsd?: number
  readonly cachedInputPer1MUsd?: number
  readonly audioInputPer1MUsd?: number
  readonly audioOutputPer1MUsd?: number
  readonly effectiveThrough?: string
  readonly notes?: string
}

export interface AudioCapabilityProfile {
  readonly input: boolean
  readonly output: boolean
  readonly realtimeLive: boolean
  readonly transcription: boolean
  readonly tts: boolean
}

export interface ModelCapabilityMetadata {
  readonly id: string
  readonly normalizedId: string
  readonly providerId: string
  readonly displayName: string
  readonly description?: string
  readonly lifecycleStatus: ModelLifecycleStatus
  readonly supportedGenerationMethods: readonly string[]
  readonly supportsText: boolean
  readonly supportsStructuredOutput: boolean | 'unknown'
  readonly supportsToolCalling: boolean | 'unknown'
  readonly supportsStreaming: boolean | 'unknown'
  readonly audioCapabilities: AudioCapabilityProfile
  readonly inputTokenLimit?: number
  readonly outputTokenLimit?: number
  /** True when input, thinking, and output tokens share one context/budget window. */
  readonly unifiedContextWindow?: boolean
  readonly supportsThinking: boolean | 'unknown'
  readonly supportedReasoningEfforts?: readonly ReasoningEffort[]
  readonly defaultReasoningEffort?: ReasoningEffort
  readonly pricingStatus: 'known' | 'unknown'
  readonly pricing?: {
    readonly freeTierAvailable?: boolean | 'unknown'
    readonly standard?: ModelPricingTier
    readonly batchOrFlex?: ModelPricingTier
  }
  readonly sourceDocs?: readonly string[]
  readonly verifiedAt?: string
  /** True when returned by an authenticated listing endpoint for the connected account. */
  readonly availableOnAccount?: boolean
  readonly compatibility: {
    readonly compatible: boolean
    readonly reasons: readonly string[]
  }
}

export interface ModelRoutingPolicy {
  readonly defaultModel: string
  readonly roleModels?: Partial<Record<WorkloadRole, string>>
  readonly roleReasoning?: Partial<Record<WorkloadRole, ReasoningEffort>>
}

export interface CompletionRequest<T = unknown> {
  readonly prompt: string
  readonly system?: string
  readonly maxTokens?: number
  readonly mode: IntelligenceMode
  readonly signal?: AbortSignal
  readonly model?: string
  readonly role?: WorkloadRole
  readonly reasoningEffort?: ReasoningEffort
  /**
   * When false (default), requesting an unsupported reasoning effort throws an error
   * instead of silently downgrading. When true, fallback is applied and flagged in response metadata.
   */
  readonly allowReasoningFallback?: boolean
  readonly temperature?: number
  readonly responseSchema?: StructuredSchemaSpec<T>
  readonly tools?: readonly ToolDefinition[]
  readonly timeoutMs?: number
  readonly retryPolicy?: RetryPolicy
}

export interface ReasoningAdjustment {
  readonly requested?: ReasoningEffort
  readonly effective?: ReasoningEffort
  readonly adjusted: boolean
  readonly note?: string
}

export interface CompletionResponse<T = unknown> {
  readonly content: string
  readonly parsed?: T
  readonly toolCalls?: readonly ToolCall[]
  readonly usage?: UsageTelemetry
  readonly model: string
  readonly providerId: string
  readonly finishReason: FinishReason
  readonly reasoningApplied?: ReasoningAdjustment
  readonly attempts: number
  readonly durationMs: number
  readonly rawIncomplete?: boolean
}

export interface CompletionStreamChunk {
  readonly textDelta?: string
  readonly thinkingDelta?: string
  readonly done: boolean
  readonly response?: CompletionResponse
}

export interface ProviderConnectionCheck {
  readonly ok: boolean
  readonly providerId: string
  readonly modelCount?: number
  readonly errorCode?: ProviderErrorCode
  readonly message: string
}

export interface IntelligenceProvider {
  readonly id: string
  readonly displayName: string
  isConfigured(): boolean
  complete<T = unknown>(request: CompletionRequest<T>): Promise<CompletionResponse<T>>
  completeStream?<T = unknown>(
    request: CompletionRequest<T>,
    onChunk: (chunk: CompletionStreamChunk) => void,
  ): Promise<CompletionResponse<T>>
  recommendedModel(mode: IntelligenceMode): string
  listModels?(options?: {
    readonly refresh?: boolean
    readonly signal?: AbortSignal
  }): Promise<readonly ModelCapabilityMetadata[]>
  getModelCapabilities?(modelId: string): ModelCapabilityMetadata | undefined
  validateConnection?(signal?: AbortSignal): Promise<ProviderConnectionCheck>
}
