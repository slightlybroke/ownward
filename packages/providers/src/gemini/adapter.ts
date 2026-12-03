import {
  FinishReason as GeminiFinishReason,
  GoogleGenAI,
  ThinkingLevel as GeminiThinkingLevel,
  type GenerateContentConfig,
  type GenerateContentParameters,
  type GenerateContentResponse,
  type Tool,
} from '@google/genai'
import {
  DEFAULT_BALANCED_MAX_OUTPUT_TOKENS,
  type ExecutionBudgetTracker,
  NormalizedProviderError,
  defaultReasoningForStage,
  getModeProfile,
  parseAndValidateStructuredOutput,
  resolveStageReasoningEffort,
  type CompletionRequest,
  type CompletionResponse,
  type CompletionStreamChunk,
  type FinishReason,
  type IntelligenceMode,
  type IntelligenceProvider,
  type ModelCapabilityMetadata,
  type ProviderConnectionCheck,
  type ReasoningEffort,
  type ToolCall,
  type UsageTelemetry,
} from '@ownward/core'
import {
  GeminiModelDiscoveryService,
  type GeminiModelClientLike,
  type GeminiModelListOutcome,
} from './discovery'
import { normalizeGeminiError } from './errors'
import {
  GEMINI_RECOMMENDED_MODELS,
  getStaticGeminiCapabilities,
  normalizeGeminiModelId,
} from './registry'

export interface GeminiClientLike extends GeminiModelClientLike {
  models: GeminiModelClientLike['models'] & {
    generateContent(params: GenerateContentParameters): Promise<GenerateContentResponse>
    generateContentStream(
      params: GenerateContentParameters,
    ): Promise<AsyncIterable<GenerateContentResponse>>
  }
}

export interface GeminiProviderOptions {
  readonly apiKey?: string
  readonly getApiKey?: () => string | undefined
  readonly defaultModel?: string
  readonly defaultTimeoutMs?: number
  readonly budgetTracker?: ExecutionBudgetTracker
  readonly clientFactory?: (apiKey: string) => GeminiClientLike
  readonly randomFn?: () => number
}

function mapReasoningToThinkingLevel(effort: ReasoningEffort): GeminiThinkingLevel {
  switch (effort) {
    case 'minimal':
      return GeminiThinkingLevel.MINIMAL
    case 'low':
      return GeminiThinkingLevel.LOW
    case 'medium':
      return GeminiThinkingLevel.MEDIUM
    case 'high':
      return GeminiThinkingLevel.HIGH
    case 'xhigh':
      return GeminiThinkingLevel.XHIGH
  }
}

function mapFinishReason(raw?: GeminiFinishReason): FinishReason {
  if (!raw) return 'unknown'
  switch (raw) {
    case GeminiFinishReason.STOP:
      return 'stop'
    case GeminiFinishReason.MAX_TOKENS:
      return 'length'
    case GeminiFinishReason.SAFETY:
    case GeminiFinishReason.PROHIBITED_CONTENT:
    case GeminiFinishReason.BLOCKLIST:
    case GeminiFinishReason.SPII:
    case GeminiFinishReason.IMAGE_SAFETY:
    case GeminiFinishReason.IMAGE_PROHIBITED_CONTENT:
      return 'safety'
    case GeminiFinishReason.RECITATION:
    case GeminiFinishReason.IMAGE_RECITATION:
      return 'recitation'
    case GeminiFinishReason.MALFORMED_FUNCTION_CALL:
    case GeminiFinishReason.UNEXPECTED_TOOL_CALL:
    case GeminiFinishReason.TOO_MANY_TOOL_CALLS:
      return 'malformed_output'
    default:
      return 'unknown'
  }
}

function estimateWorstCaseRequestReserve<T>(
  request: CompletionRequest<T>,
  config: GenerateContentConfig,
  capabilities?: ModelCapabilityMetadata,
): { readonly estimatedWorstCaseCostUsd?: number; readonly estimatedWorstCaseTokens: number } {
  const approxInputChars = request.prompt.length + (request.system?.length ?? 0)
  const approxInputTokens = Math.max(1, Math.ceil(approxInputChars / 3))
  const maxOut = config.maxOutputTokens ?? DEFAULT_BALANCED_MAX_OUTPUT_TOKENS
  const estimatedWorstCaseTokens = approxInputTokens + maxOut
  const pricing = capabilities?.pricing?.standard

  if (
    capabilities?.pricingStatus === 'known' &&
    pricing?.inputPer1MUsd !== undefined &&
    pricing?.outputPer1MUsd !== undefined
  ) {
    const worstCaseCost =
      (approxInputTokens / 1_000_000) * pricing.inputPer1MUsd +
      (maxOut / 1_000_000) * pricing.outputPer1MUsd
    return {
      estimatedWorstCaseCostUsd: Number(worstCaseCost.toFixed(6)),
      estimatedWorstCaseTokens,
    }
  }
  return { estimatedWorstCaseTokens }
}

function computeUsageTelemetry(
  response: GenerateContentResponse,
  capabilities?: ModelCapabilityMetadata,
): UsageTelemetry | undefined {
  const meta = response.usageMetadata
  if (!meta) return undefined

  const promptTokens = meta.promptTokenCount ?? 0
  const cachedInputTokens = meta.cachedContentTokenCount ?? 0
  const completionTokens = meta.candidatesTokenCount ?? 0
  const thinkingTokens = meta.thoughtsTokenCount ?? 0
  const toolUsePromptTokens = meta.toolUsePromptTokenCount ?? 0
  const totalTokens =
    meta.totalTokenCount ?? promptTokens + completionTokens + thinkingTokens + toolUsePromptTokens

  const pricing = capabilities?.pricing?.standard
  let estimatedCostUsd: number | undefined
  let pricingStatus: 'known' | 'unknown' = 'unknown'

  if (
    capabilities?.pricingStatus === 'known' &&
    pricing?.inputPer1MUsd !== undefined &&
    pricing?.outputPer1MUsd !== undefined
  ) {
    pricingStatus = 'known'
    const uncachedInput = Math.max(0, promptTokens - cachedInputTokens)
    const cachedRate = pricing.cachedInputPer1MUsd ?? pricing.inputPer1MUsd
    const inputCost =
      (uncachedInput / 1_000_000) * pricing.inputPer1MUsd +
      (cachedInputTokens / 1_000_000) * cachedRate
    // Thinking tokens are billed at the output token rate
    const outputCost = ((completionTokens + thinkingTokens) / 1_000_000) * pricing.outputPer1MUsd
    estimatedCostUsd = Number((inputCost + outputCost).toFixed(6))
  }

  return {
    promptTokens,
    completionTokens,
    totalTokens,
    pricingStatus,
    ...(cachedInputTokens > 0 ? { cachedInputTokens } : {}),
    ...(thinkingTokens > 0 ? { thinkingTokens } : {}),
    ...(toolUsePromptTokens > 0 ? { toolUsePromptTokens } : {}),
    ...(estimatedCostUsd !== undefined ? { estimatedCostUsd } : {}),
  }
}

function extractToolCalls(response: GenerateContentResponse): ToolCall[] | undefined {
  const parts = response.candidates?.[0]?.content?.parts
  if (!parts || parts.length === 0) return undefined

  const calls: ToolCall[] = []
  for (const part of parts) {
    if (part.functionCall && part.functionCall.name) {
      calls.push({
        ...(part.functionCall.id !== undefined ? { id: part.functionCall.id } : {}),
        name: part.functionCall.name,
        arguments: (part.functionCall.args as Record<string, unknown> | undefined) ?? {},
        ...(part.thoughtSignature !== undefined
          ? { opaqueMetadata: { thoughtSignature: part.thoughtSignature } }
          : {}),
      })
    }
  }
  return calls.length > 0 ? calls : undefined
}

function extractTextPartsOnly(response: GenerateContentResponse): string {
  const parts = response.candidates?.[0]?.content?.parts
  if (!parts) return ''
  let text = ''
  for (const part of parts) {
    // Never treat model thought parts as final answer/JSON output
    if (!part.thought && typeof part.text === 'string') {
      text += part.text
    }
  }
  return text
}

/**
 * Google Gemini provider adapter powered by `@google/genai@3.6.1`.
 * Keeps all Gemini SDK types isolated from `@ownward/core` and downstream consumers.
 */
export class GeminiProvider implements IntelligenceProvider {
  readonly id = 'gemini'
  readonly displayName = 'Google Gemini'

  private readonly discovery: GeminiModelDiscoveryService
  private readonly defaultModel: string
  private readonly defaultTimeoutMs: number
  private readonly budgetTracker?: ExecutionBudgetTracker
  private readonly clientFactory: (apiKey: string) => GeminiClientLike

  constructor(private readonly options: GeminiProviderOptions = {}) {
    this.defaultModel = normalizeGeminiModelId(
      options.defaultModel ?? GEMINI_RECOMMENDED_MODELS[0] ?? 'gemini-4-hydrogen',
    )
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 300_000
    if (options.budgetTracker) {
      this.budgetTracker = options.budgetTracker
    }
    this.clientFactory =
      options.clientFactory ??
      ((apiKey: string) =>
        new GoogleGenAI({
          apiKey,
          httpOptions: {
            timeout: this.defaultTimeoutMs,
            retryOptions: { attempts: 1 },
          },
        }) as unknown as GeminiClientLike)

    this.discovery = new GeminiModelDiscoveryService(() => this.requireClient())
  }

  private getApiKey(): string | undefined {
    const key = this.options.getApiKey ? this.options.getApiKey() : this.options.apiKey
    const trimmed = key?.trim()
    return trimmed && trimmed.length > 0 ? trimmed : undefined
  }

  isConfigured(): boolean {
    return this.getApiKey() !== undefined
  }

  recommendedModel(_mode: IntelligenceMode): string {
    return this.defaultModel
  }

  getModelCapabilities(modelId: string): ModelCapabilityMetadata | undefined {
    return (
      this.discovery.getCachedModel(modelId) ??
      getStaticGeminiCapabilities(normalizeGeminiModelId(modelId))
    )
  }

  async listModelsDetailed(options?: {
    readonly refresh?: boolean
    readonly compatibleOnly?: boolean
  }): Promise<GeminiModelListOutcome> {
    try {
      return await this.discovery.listModelsDetailed({
        ...(options?.refresh !== undefined ? { refresh: options.refresh } : {}),
        ...(options?.compatibleOnly !== undefined ? { compatibleOnly: options.compatibleOnly } : {}),
        timeoutMs: 30_000,
      })
    } catch (err) {
      throw normalizeGeminiError(err)
    }
  }

  async listModels(options?: {
    readonly refresh?: boolean
    readonly signal?: AbortSignal
  }): Promise<readonly ModelCapabilityMetadata[]> {
    const detailed = await this.listModelsDetailed(options)
    return detailed.models
  }

  async validateConnection(signal?: AbortSignal): Promise<ProviderConnectionCheck> {
    if (!this.isConfigured()) {
      return {
        ok: false,
        providerId: this.id,
        errorCode: 'invalid_credentials',
        message: 'No Gemini API key is configured.',
      }
    }

    try {
      const models = await this.listModels({
        refresh: true,
        ...(signal ? { signal } : {}),
      })
      return {
        ok: true,
        providerId: this.id,
        modelCount: models.length,
        message: `Connected to Gemini API (${models.length} models listed).`,
      }
    } catch (err) {
      const normalized = normalizeGeminiError(err)
      return {
        ok: false,
        providerId: this.id,
        errorCode: normalized.code,
        message: normalized.message,
      }
    }
  }

  async complete<T = unknown>(request: CompletionRequest<T>): Promise<CompletionResponse<T>> {
    const start = Date.now()
    const modelId = normalizeGeminiModelId(request.model ?? this.defaultModel)
    const capabilities = this.getModelCapabilities(modelId)
    const { config, reasoningApplied } = this.buildGenerateConfig(request, modelId, capabilities)

    const maxAttempts = Math.max(1, request.retryPolicy?.maxAttempts ?? 1)
    let attempts = 0
    let lastError: NormalizedProviderError | undefined
    const worstCaseReserve = estimateWorstCaseRequestReserve(request, config, capabilities)

    while (attempts < maxAttempts) {
      let reservationId: string | undefined
      try {
        reservationId = await this.budgetTracker?.reserveAttempt(
          this.id,
          worstCaseReserve,
          {
            model: modelId,
            ...(request.role !== undefined ? { role: request.role } : {}),
          },
        )
      } catch (reserveErr) {
        if (lastError) {
          const reserveMsg = reserveErr instanceof Error ? reserveErr.message : String(reserveErr)
          const reserveCode =
            reserveErr instanceof NormalizedProviderError ? reserveErr.code : 'budget_exceeded'
          throw new NormalizedProviderError({
            code: reserveCode,
            providerId: this.id,
            retryable: false,
            ...(lastError.httpStatus !== undefined ? { httpStatus: lastError.httpStatus } : {}),
            cause: lastError,
            message: `${reserveMsg} (Original attempt-${attempts} error [${lastError.code}${lastError.httpStatus !== undefined ? ` HTTP ${lastError.httpStatus}` : ''}]: ${lastError.message})`,
          })
        }
        throw reserveErr
      }
      attempts += 1
      let recordedThisAttempt = false

      try {
        const client = this.requireClient()
        const response = await client.models.generateContent({
          model: modelId,
          contents: request.prompt,
          config,
        })

        recordedThisAttempt = true
        return await this.processResponse(response, {
          request,
          modelId,
          ...(capabilities !== undefined ? { capabilities } : {}),
          reasoningApplied,
          attempts,
          durationMs: Date.now() - start,
          ...(reservationId !== undefined ? { reservationId } : {}),
        })
      } catch (err) {
        const normalized = normalizeGeminiError(err)
        lastError = normalized

        if (!recordedThisAttempt) {
          const outcome =
            normalized.code === 'timeout'
              ? 'timeout'
              : normalized.code === 'cancelled'
                ? 'aborted'
                : 'failed'
          await this.budgetTracker?.reconcileAttempt(reservationId, {
            model: modelId,
            ...(request.role !== undefined ? { role: request.role } : {}),
            outcome,
            errorCode: normalized.code,
            ...(normalized.httpStatus !== undefined ? { httpStatus: normalized.httpStatus } : {}),
            errorMessage: normalized.message.slice(0, 400),
          })
        }

        if (
          !normalized.retryable ||
          attempts >= maxAttempts ||
          normalized.code === 'quota_exhausted' ||
          (normalized.retryAfterMs !== undefined && normalized.retryAfterMs > 15_000)
        ) {
          throw normalized
        }

        const baseDelay = request.retryPolicy?.initialDelayMs ?? 1_000
        const maxDelay = request.retryPolicy?.maxDelayMs ?? 15_000
        const expDelay = baseDelay * Math.pow(2, attempts - 1)
        const rand = this.options.randomFn ? this.options.randomFn() : Math.random()
        // Bounded full/equal jitter (0.5x..1.0x) while honoring Retry-After up to maxDelay
        const jittered = Math.round(expDelay * (0.5 + 0.5 * rand))
        const retryWait =
          normalized.retryAfterMs !== undefined
            ? Math.max(jittered, normalized.retryAfterMs)
            : jittered
        const delayMs = Math.min(maxDelay, retryWait)
        await sleepWithAbort(delayMs, request.signal)
      }
    }

    throw lastError ?? new NormalizedProviderError({
      code: 'provider_error',
      providerId: this.id,
      retryable: false,
      message: 'Gemini request failed without a diagnostic error.',
    })
  }

  async completeStream<T = unknown>(
    request: CompletionRequest<T>,
    onChunk: (chunk: CompletionStreamChunk) => void,
  ): Promise<CompletionResponse<T>> {
    const start = Date.now()
    const modelId = normalizeGeminiModelId(request.model ?? this.defaultModel)
    const capabilities = this.getModelCapabilities(modelId)
    const { config, reasoningApplied } = this.buildGenerateConfig(request, modelId, capabilities)

    const worstCaseReserve = estimateWorstCaseRequestReserve(request, config, capabilities)
    const reservationId = await this.budgetTracker?.reserveAttempt(
      this.id,
      worstCaseReserve,
      {
        model: modelId,
        ...(request.role !== undefined ? { role: request.role } : {}),
      },
    )
    let recordedStreamAttempt = false

    try {
      const client = this.requireClient()
      const stream = await client.models.generateContentStream({
        model: modelId,
        contents: request.prompt,
        config,
      })

      let lastChunk: GenerateContentResponse | undefined
      let accumulatedText = ''

      for await (const chunk of stream) {
        lastChunk = chunk
        const parts = chunk.candidates?.[0]?.content?.parts ?? []
        let textDelta = ''
        let thinkingDelta = ''
        for (const part of parts) {
          if (part.thought && typeof part.text === 'string') {
            thinkingDelta += part.text
          } else if (typeof part.text === 'string') {
            textDelta += part.text
            accumulatedText += part.text
          }
        }
        onChunk({
          ...(textDelta ? { textDelta } : {}),
          ...(thinkingDelta ? { thinkingDelta } : {}),
          done: false,
        })
      }

      if (!lastChunk) {
        throw new NormalizedProviderError({
          code: 'provider_error',
          providerId: this.id,
          retryable: true,
          message: 'Gemini stream completed without yielding any response chunks.',
        })
      }

      recordedStreamAttempt = true
      const finalResponse = await this.processResponse(lastChunk, {
        request,
        modelId,
        ...(capabilities !== undefined ? { capabilities } : {}),
        reasoningApplied,
        attempts: 1,
        durationMs: Date.now() - start,
        overrideText: accumulatedText,
        ...(reservationId !== undefined ? { reservationId } : {}),
      })
      onChunk({ done: true, response: finalResponse })
      return finalResponse
    } catch (err) {
      const normalized = normalizeGeminiError(err)
      if (!recordedStreamAttempt) {
        await this.budgetTracker?.reconcileAttempt(reservationId, {
          model: modelId,
          ...(request.role !== undefined ? { role: request.role } : {}),
          outcome:
            normalized.code === 'timeout'
              ? 'timeout'
              : normalized.code === 'cancelled'
                ? 'aborted'
                : 'failed',
        })
      }
      throw normalized
    }
  }

  private requireClient(): GeminiClientLike {
    const apiKey = this.getApiKey()
    if (!apiKey) {
      throw new NormalizedProviderError({
        code: 'invalid_credentials',
        providerId: this.id,
        retryable: false,
        message: 'Gemini API key is missing. Connect a Gemini API key before making requests.',
      })
    }
    return this.clientFactory(apiKey)
  }

  private buildGenerateConfig<T>(
    request: CompletionRequest<T>,
    modelId: string,
    capabilities?: ModelCapabilityMetadata,
  ) {
    const modeProfile = getModeProfile(request.mode)
    const desiredEffort =
      request.reasoningEffort ?? defaultReasoningForStage(request.mode, request.role)

    const reasoningApplied = resolveStageReasoningEffort({
      requested: desiredEffort,
      ...(capabilities !== undefined ? { capabilities } : {}),
      providerId: this.id,
      modelId,
      ...(request.allowReasoningFallback !== undefined
        ? { allowFallback: request.allowReasoningFallback }
        : {}),
    })

    const requestedMaxTokens =
      request.maxTokens ??
      modeProfile.defaultMaxOutputTokens ??
      DEFAULT_BALANCED_MAX_OUTPUT_TOKENS
    const maxOutputTokens =
      capabilities?.outputTokenLimit !== undefined
        ? Math.min(requestedMaxTokens, capabilities.outputTokenLimit)
        : requestedMaxTokens

    const tools: Tool[] | undefined =
      request.tools && request.tools.length > 0
        ? [
          {
            functionDeclarations: request.tools.map((t) => ({
              name: t.name,
              description: t.description,
              parametersJsonSchema: t.parametersJsonSchema,
            })),
          },
        ]
        : undefined

    const config: GenerateContentConfig = {
      maxOutputTokens,
      automaticContinuation: false,
      httpOptions: {
        timeout: request.timeoutMs ?? this.defaultTimeoutMs,
        retryOptions: { attempts: 1 },
      },
      ...(request.signal !== undefined ? { abortSignal: request.signal } : {}),
      ...(request.system !== undefined ? { systemInstruction: request.system } : {}),
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(reasoningApplied.effective !== undefined
        ? {
          thinkingConfig: {
            thinkingLevel: mapReasoningToThinkingLevel(reasoningApplied.effective),
          },
        }
        : {}),
      ...(request.responseSchema !== undefined
        ? {
          responseMimeType: 'application/json',
          responseJsonSchema: request.responseSchema.jsonSchema,
        }
        : {}),
      ...(tools !== undefined ? { tools } : {}),
    }

    return { config, reasoningApplied }
  }

  private async processResponse<T>(
    response: GenerateContentResponse,
    ctx: {
      readonly request: CompletionRequest<T>
      readonly modelId: string
      readonly capabilities?: ModelCapabilityMetadata
      readonly reasoningApplied: CompletionResponse['reasoningApplied']
      readonly attempts: number
      readonly durationMs: number
      readonly overrideText?: string
      readonly reservationId?: string
    },
  ): Promise<CompletionResponse<T>> {
    const usage = computeUsageTelemetry(response, ctx.capabilities)
    await this.budgetTracker?.reconcileAttempt(ctx.reservationId, {
      model: ctx.modelId,
      ...(ctx.request.role !== undefined ? { role: ctx.request.role } : {}),
      outcome: 'succeeded',
      ...(usage !== undefined ? { usage } : {}),
    })

    if (response.promptFeedback?.blockReason) {
      throw new NormalizedProviderError({
        code: 'safety_blocked',
        providerId: this.id,
        retryable: false,
        message: `Gemini blocked the prompt (${response.promptFeedback.blockReason}).`,
      })
    }

    const candidate = response.candidates?.[0]
    const finishReason = mapFinishReason(candidate?.finishReason)

    if (finishReason === 'safety' || finishReason === 'recitation') {
      throw new NormalizedProviderError({
        code: 'safety_blocked',
        providerId: this.id,
        retryable: false,
        message: `Gemini blocked the response with finishReason="${candidate?.finishReason}".`,
      })
    }

    const content = ctx.overrideText !== undefined ? ctx.overrideText : extractTextPartsOnly(response)
    const toolCalls = extractToolCalls(response)
    const rawIncomplete = finishReason === 'length'

    if (finishReason === 'length' && ctx.request.responseSchema) {
      throw new NormalizedProviderError({
        code: 'output_truncated',
        providerId: this.id,
        retryable: true,
        message: `Gemini response for "${ctx.request.responseSchema.name}" truncated at maxOutputTokens before completion.`,
      })
    }

    let parsed: T | undefined
    if (ctx.request.responseSchema) {
      parsed = parseAndValidateStructuredOutput(content, ctx.request.responseSchema, this.id)
    }

    return {
      content,
      ...(parsed !== undefined ? { parsed } : {}),
      ...(toolCalls !== undefined ? { toolCalls } : {}),
      ...(usage !== undefined ? { usage } : {}),
      model: ctx.modelId,
      providerId: this.id,
      finishReason: toolCalls && toolCalls.length > 0 && finishReason === 'stop' ? 'tool_calls' : finishReason,
      ...(ctx.reasoningApplied !== undefined ? { reasoningApplied: ctx.reasoningApplied } : {}),
      attempts: ctx.attempts,
      durationMs: ctx.durationMs,
      ...(rawIncomplete ? { rawIncomplete: true } : {}),
    }
  }
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('The operation was aborted', 'AbortError'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    function onAbort() {
      clearTimeout(timer)
      reject(new DOMException('The operation was aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
