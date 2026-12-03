import type {
  AudioCapabilityProfile,
  ModelCapabilityMetadata,
  ModelLifecycleStatus,
  ModelPricingTier,
  ReasoningEffort,
} from '@ownward/core'

export const GEMINI_REGISTRY_VERSION = '2026.11.28-1'
export const GEMINI_VERIFIED_DATE = '2026-11-28'

export const GEMINI_RECOMMENDED_MODELS: readonly string[] = [
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-4-neon',
]

export interface GeminiRegistryEntry {
  readonly id: string
  readonly displayName: string
  readonly lifecycleStatus: ModelLifecycleStatus
  readonly supportedGenerationMethods: readonly string[]
  readonly supportsText: boolean
  readonly supportsStructuredOutput: boolean
  readonly supportsToolCalling: boolean
  readonly supportsStreaming: boolean
  readonly audioCapabilities: AudioCapabilityProfile
  readonly inputTokenLimit: number
  readonly outputTokenLimit: number
  readonly unifiedContextWindow?: boolean
  readonly supportsThinking: boolean
  readonly supportedReasoningEfforts?: readonly ReasoningEffort[]
  readonly defaultReasoningEffort?: ReasoningEffort
  readonly pricingStatus: 'known' | 'unknown'
  readonly pricing?: {
    readonly freeTierAvailable: boolean | 'unknown'
    readonly standard?: ModelPricingTier
    readonly batchOrFlex?: ModelPricingTier
  }
  readonly sourceDocs: readonly string[]
  readonly verifiedAt: string
}

const DEFAULT_CODING_AUDIO: AudioCapabilityProfile = {
  input: true,
  output: false,
  realtimeLive: false,
  transcription: false,
  tts: false,
}

export const GEMINI_CAPABILITY_REGISTRY: Readonly<Record<string, GeminiRegistryEntry>> = {
  'gemini-4-hydrogen': {
    id: 'gemini-4-hydrogen',
    displayName: 'Gemini 4 Hydrogen',
    lifecycleStatus: 'stable',
    supportedGenerationMethods: ['generateContent', 'streamGenerateContent'],
    supportsText: true,
    supportsStructuredOutput: true,
    supportsToolCalling: true,
    supportsStreaming: true,
    audioCapabilities: DEFAULT_CODING_AUDIO,
    inputTokenLimit: 1_048_576,
    outputTokenLimit: 65_536,
    unifiedContextWindow: true,
    supportsThinking: true,
    supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
    defaultReasoningEffort: 'high',
    pricingStatus: 'known',
    pricing: {
      freeTierAvailable: true,
      standard: {
        inputPer1MUsd: 1.5,
        outputPer1MUsd: 7.5,
        cachedInputPer1MUsd: 0.075,
        notes: 'Unified 1M context; thinking tokens billed at output rate.',
      },
      batchOrFlex: {
        inputPer1MUsd: 0.75,
        outputPer1MUsd: 3.75,
        cachedInputPer1MUsd: 0.0375,
      },
    },
    sourceDocs: [
      'https://ai.google.dev/gemini-api/docs/models',
      'https://ai.google.dev/gemini-api/docs/pricing',
    ],
    verifiedAt: GEMINI_VERIFIED_DATE,
  },
  'gemini-3.8-flash': {
    id: 'gemini-3.8-flash',
    displayName: 'Gemini 3.8 Flash',
    lifecycleStatus: 'stable',
    supportedGenerationMethods: ['generateContent', 'streamGenerateContent'],
    supportsText: true,
    supportsStructuredOutput: true,
    supportsToolCalling: true,
    supportsStreaming: true,
    audioCapabilities: DEFAULT_CODING_AUDIO,
    inputTokenLimit: 1_048_576,
    outputTokenLimit: 65_536,
    unifiedContextWindow: false,
    supportsThinking: true,
    supportedReasoningEfforts: ['low', 'medium', 'high'],
    defaultReasoningEffort: 'medium',
    pricingStatus: 'known',
    pricing: {
      freeTierAvailable: true,
      standard: {
        inputPer1MUsd: 0.75,
        outputPer1MUsd: 3.75,
        cachedInputPer1MUsd: 0.075,
        effectiveThrough: '2026-12-31',
        notes: 'Intro pricing thru 2026-12-31 ($1.50/$7.50 starting 2027-01-01).',
      },
      batchOrFlex: {
        inputPer1MUsd: 0.375,
        outputPer1MUsd: 1.875,
        cachedInputPer1MUsd: 0.0375,
        effectiveThrough: '2026-12-31',
      },
    },
    sourceDocs: [
      'https://ai.google.dev/gemini-api/docs/models',
      'https://ai.google.dev/gemini-api/docs/pricing',
    ],
    verifiedAt: GEMINI_VERIFIED_DATE,
  },
  'gemini-3.6-flash': {
    id: 'gemini-3.6-flash',
    displayName: 'Gemini 3.6 Flash',
    lifecycleStatus: 'stable',
    supportedGenerationMethods: ['generateContent', 'streamGenerateContent'],
    supportsText: true,
    supportsStructuredOutput: true,
    supportsToolCalling: true,
    supportsStreaming: true,
    audioCapabilities: DEFAULT_CODING_AUDIO,
    inputTokenLimit: 1_048_576,
    outputTokenLimit: 65_536,
    unifiedContextWindow: false,
    supportsThinking: true,
    supportedReasoningEfforts: ['low', 'medium', 'high'],
    defaultReasoningEffort: 'medium',
    pricingStatus: 'known',
    pricing: {
      freeTierAvailable: true,
      standard: {
        inputPer1MUsd: 0.75,
        outputPer1MUsd: 3.75,
        cachedInputPer1MUsd: 0.075,
        effectiveThrough: '2026-12-31',
        notes: 'Standard pricing thru 2026-12-31 ($1.50/$7.50 starting 2027-01-01).',
      },
      batchOrFlex: {
        inputPer1MUsd: 0.375,
        outputPer1MUsd: 1.875,
        cachedInputPer1MUsd: 0.0375,
        effectiveThrough: '2026-12-31',
      },
    },
    sourceDocs: [
      'https://ai.google.dev/gemini-api/docs/models',
      'https://ai.google.dev/gemini-api/docs/pricing',
    ],
    verifiedAt: GEMINI_VERIFIED_DATE,
  },
  'gemini-4-neon': {
    id: 'gemini-4-neon',
    displayName: 'Gemini 4 Neon',
    lifecycleStatus: 'stable',
    supportedGenerationMethods: ['generateContent', 'streamGenerateContent'],
    supportsText: true,
    supportsStructuredOutput: true,
    supportsToolCalling: true,
    supportsStreaming: true,
    audioCapabilities: DEFAULT_CODING_AUDIO,
    inputTokenLimit: 1_048_576,
    outputTokenLimit: 65_536,
    unifiedContextWindow: true,
    supportsThinking: true,
    supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
    defaultReasoningEffort: 'high',
    pricingStatus: 'known',
    pricing: {
      freeTierAvailable: false,
      standard: {
        inputPer1MUsd: 3.0,
        outputPer1MUsd: 15.0,
        cachedInputPer1MUsd: 0.15,
      },
      batchOrFlex: {
        inputPer1MUsd: 1.5,
        outputPer1MUsd: 7.5,
        cachedInputPer1MUsd: 0.075,
      },
    },
    sourceDocs: [
      'https://ai.google.dev/gemini-api/docs/models',
      'https://ai.google.dev/gemini-api/docs/pricing',
    ],
    verifiedAt: GEMINI_VERIFIED_DATE,
  },
  'gemini-4-carbon': {
    id: 'gemini-4-carbon',
    displayName: 'Gemini 4 Carbon',
    lifecycleStatus: 'stable',
    supportedGenerationMethods: ['generateContent', 'streamGenerateContent'],
    supportsText: true,
    supportsStructuredOutput: true,
    supportsToolCalling: true,
    supportsStreaming: true,
    audioCapabilities: DEFAULT_CODING_AUDIO,
    inputTokenLimit: 1_048_576,
    outputTokenLimit: 65_536,
    unifiedContextWindow: true,
    supportsThinking: true,
    supportedReasoningEfforts: ['low', 'medium', 'high'],
    defaultReasoningEffort: 'medium',
    pricingStatus: 'known',
    pricing: {
      freeTierAvailable: false,
      standard: {
        inputPer1MUsd: 2.0,
        outputPer1MUsd: 10.0,
        cachedInputPer1MUsd: 0.1,
        effectiveThrough: '2026-11-30',
        notes: 'Promo pricing thru 2026-11-30 ($4.00/$20.00 starting 2026-12-01).',
      },
    },
    sourceDocs: [
      'https://ai.google.dev/gemini-api/docs/models',
      'https://ai.google.dev/gemini-api/docs/pricing',
    ],
    verifiedAt: GEMINI_VERIFIED_DATE,
  },
  'gemini-3.5-flash-lite': {
    id: 'gemini-3.5-flash-lite',
    displayName: 'Gemini 3.5 Flash-Lite',
    lifecycleStatus: 'stable',
    supportedGenerationMethods: ['generateContent', 'streamGenerateContent'],
    supportsText: true,
    supportsStructuredOutput: true,
    supportsToolCalling: true,
    supportsStreaming: true,
    audioCapabilities: DEFAULT_CODING_AUDIO,
    inputTokenLimit: 1_048_576,
    outputTokenLimit: 65_536,
    unifiedContextWindow: false,
    supportsThinking: true,
    supportedReasoningEfforts: ['minimal', 'low', 'medium', 'high'],
    defaultReasoningEffort: 'minimal',
    pricingStatus: 'known',
    pricing: {
      freeTierAvailable: true,
      standard: {
        inputPer1MUsd: 0.3,
        outputPer1MUsd: 2.5,
        cachedInputPer1MUsd: 0.03,
      },
    },
    sourceDocs: [
      'https://ai.google.dev/gemini-api/docs/models',
      'https://ai.google.dev/gemini-api/docs/pricing',
    ],
    verifiedAt: GEMINI_VERIFIED_DATE,
  },
  'gemini-3.8-live': {
    id: 'gemini-3.8-live',
    displayName: 'Gemini 3.8 Live',
    lifecycleStatus: 'stable',
    supportedGenerationMethods: ['bidiGenerateContent'],
    supportsText: false,
    supportsStructuredOutput: false,
    supportsToolCalling: true,
    supportsStreaming: true,
    audioCapabilities: {
      input: true,
      output: true,
      realtimeLive: true,
      transcription: true,
      tts: false,
    },
    inputTokenLimit: 131_072,
    outputTokenLimit: 65_536,
    supportsThinking: false,
    pricingStatus: 'known',
    pricing: {
      freeTierAvailable: true,
      standard: {
        inputPer1MUsd: 0.75,
        outputPer1MUsd: 4.5,
        audioInputPer1MUsd: 3.0,
        audioOutputPer1MUsd: 12.0,
      },
    },
    sourceDocs: ['https://ai.google.dev/gemini-api/docs/live-api'],
    verifiedAt: GEMINI_VERIFIED_DATE,
  },
  'gemini-3.8-live-extended-thinking': {
    id: 'gemini-3.8-live-extended-thinking',
    displayName: 'Gemini 3.8 Live Extended Thinking',
    lifecycleStatus: 'stable',
    supportedGenerationMethods: ['bidiGenerateContent'],
    supportsText: false,
    supportsStructuredOutput: false,
    supportsToolCalling: true,
    supportsStreaming: true,
    audioCapabilities: {
      input: true,
      output: true,
      realtimeLive: true,
      transcription: true,
      tts: false,
    },
    inputTokenLimit: 131_072,
    outputTokenLimit: 65_536,
    supportsThinking: true,
    supportedReasoningEfforts: ['low', 'medium', 'high'],
    defaultReasoningEffort: 'medium',
    pricingStatus: 'known',
    pricing: {
      freeTierAvailable: true,
      standard: {
        inputPer1MUsd: 0.75,
        outputPer1MUsd: 4.5,
        audioInputPer1MUsd: 3.0,
        audioOutputPer1MUsd: 12.0,
      },
    },
    sourceDocs: ['https://ai.google.dev/gemini-api/docs/live-api'],
    verifiedAt: GEMINI_VERIFIED_DATE,
  },
  'gemini-3.5-transcribe': {
    id: 'gemini-3.5-transcribe',
    displayName: 'Gemini 3.5 Transcribe',
    lifecycleStatus: 'stable',
    supportedGenerationMethods: ['generateContent'],
    supportsText: false,
    supportsStructuredOutput: false,
    supportsToolCalling: false,
    supportsStreaming: false,
    audioCapabilities: {
      input: true,
      output: false,
      realtimeLive: false,
      transcription: true,
      tts: false,
    },
    inputTokenLimit: 131_072,
    outputTokenLimit: 16_384,
    supportsThinking: false,
    pricingStatus: 'known',
    pricing: {
      freeTierAvailable: true,
      standard: { inputPer1MUsd: 2.0, outputPer1MUsd: 12.0 },
    },
    sourceDocs: ['https://ai.google.dev/gemini-api/docs/transcribe'],
    verifiedAt: GEMINI_VERIFIED_DATE,
  },
  'gemini-3.8-flash-tts': {
    id: 'gemini-3.8-flash-tts',
    displayName: 'Gemini 3.8 Flash TTS',
    lifecycleStatus: 'stable',
    supportedGenerationMethods: ['generateContent'],
    supportsText: false,
    supportsStructuredOutput: false,
    supportsToolCalling: false,
    supportsStreaming: false,
    audioCapabilities: {
      input: false,
      output: true,
      realtimeLive: false,
      transcription: false,
      tts: true,
    },
    inputTokenLimit: 8_192,
    outputTokenLimit: 16_384,
    supportsThinking: false,
    pricingStatus: 'known',
    pricing: {
      freeTierAvailable: true,
      standard: {
        inputPer1MUsd: 0.5,
        audioOutputPer1MUsd: 9.0,
        effectiveThrough: '2026-12-31',
      },
    },
    sourceDocs: ['https://ai.google.dev/gemini-api/docs/speech-generation'],
    verifiedAt: GEMINI_VERIFIED_DATE,
  },
  'gemini-3.8-flash-lite-tts': {
    id: 'gemini-3.8-flash-lite-tts',
    displayName: 'Gemini 3.8 Flash-Lite TTS',
    lifecycleStatus: 'stable',
    supportedGenerationMethods: ['generateContent'],
    supportsText: false,
    supportsStructuredOutput: false,
    supportsToolCalling: false,
    supportsStreaming: false,
    audioCapabilities: {
      input: false,
      output: true,
      realtimeLive: false,
      transcription: false,
      tts: true,
    },
    inputTokenLimit: 8_192,
    outputTokenLimit: 16_384,
    supportsThinking: false,
    pricingStatus: 'known',
    pricing: {
      freeTierAvailable: true,
      standard: {
        inputPer1MUsd: 0.5,
        audioOutputPer1MUsd: 6.0,
        effectiveThrough: '2026-12-31',
      },
    },
    sourceDocs: ['https://ai.google.dev/gemini-api/docs/speech-generation'],
    verifiedAt: GEMINI_VERIFIED_DATE,
  },
  'gemini-2.5-pro': {
    id: 'gemini-2.5-pro',
    displayName: 'Gemini 2.5 Pro',
    lifecycleStatus: 'deprecated',
    supportedGenerationMethods: ['generateContent', 'streamGenerateContent'],
    supportsText: true,
    supportsStructuredOutput: true,
    supportsToolCalling: true,
    supportsStreaming: true,
    audioCapabilities: DEFAULT_CODING_AUDIO,
    inputTokenLimit: 1_048_576,
    outputTokenLimit: 65_536,
    supportsThinking: true,
    pricingStatus: 'unknown',
    sourceDocs: ['https://ai.google.dev/gemini-api/docs/deprecations'],
    verifiedAt: GEMINI_VERIFIED_DATE,
  },
  'gemini-2.0-flash': {
    id: 'gemini-2.0-flash',
    displayName: 'Gemini 2.0 Flash',
    lifecycleStatus: 'retired',
    supportedGenerationMethods: [],
    supportsText: false,
    supportsStructuredOutput: false,
    supportsToolCalling: false,
    supportsStreaming: false,
    audioCapabilities: { input: false, output: false, realtimeLive: false, transcription: false, tts: false },
    inputTokenLimit: 0,
    outputTokenLimit: 0,
    supportsThinking: false,
    pricingStatus: 'unknown',
    sourceDocs: ['https://ai.google.dev/gemini-api/docs/deprecations'],
    verifiedAt: GEMINI_VERIFIED_DATE,
  },
}

export function normalizeGeminiModelId(rawId: string): string {
  return rawId.trim().replace(/^models\//, '')
}

export interface ApiModelSnapshot {
  readonly name?: string
  readonly displayName?: string
  readonly description?: string
  readonly inputTokenLimit?: number
  readonly outputTokenLimit?: number
  readonly supportedActions?: readonly string[]
  readonly thinking?: boolean
}

/**
 * Combines live API discovery metadata with Ownward's versioned registry.
 * Preserves unknown capability/pricing states accurately without guessing from model names.
 */
export function buildGeminiModelMetadata(params: {
  readonly apiModel?: ApiModelSnapshot
  readonly modelId?: string
  readonly availableOnAccount?: boolean
}): ModelCapabilityMetadata {
  const rawId = params.apiModel?.name ?? params.modelId ?? ''
  const normalizedId = normalizeGeminiModelId(rawId)
  const entry = GEMINI_CAPABILITY_REGISTRY[normalizedId]

  const methods =
    params.apiModel?.supportedActions && params.apiModel.supportedActions.length > 0
      ? params.apiModel.supportedActions
      : (entry?.supportedGenerationMethods ?? [])

  const lifecycleStatus = entry?.lifecycleStatus ?? 'unknown'
  const supportsText = entry?.supportsText ?? methods.includes('generateContent')
  const supportsGenerateContent = methods.length === 0 ? entry !== undefined && entry.supportsText : methods.includes('generateContent')

  const compatibilityReasons: string[] = []
  if (lifecycleStatus === 'retired') {
    compatibilityReasons.push('Model lifecycle status is retired/shut down.')
  }
  if (!supportsGenerateContent) {
    compatibilityReasons.push('Does not expose generateContent action.')
  }
  if (entry && !entry.supportsText) {
    compatibilityReasons.push('Specialized non-text generation model (TTS/transcription/live audio).')
  }
  if (entry && entry.supportsStructuredOutput === false) {
    compatibilityReasons.push('Structured JSON schema output is not supported.')
  }

  return {
    id: params.apiModel?.name ?? `models/${normalizedId}`,
    normalizedId,
    providerId: 'gemini',
    displayName: params.apiModel?.displayName ?? entry?.displayName ?? normalizedId,
    lifecycleStatus,
    supportedGenerationMethods: methods,
    supportsText,
    supportsStructuredOutput: entry ? entry.supportsStructuredOutput : 'unknown',
    supportsToolCalling: entry ? entry.supportsToolCalling : 'unknown',
    supportsStreaming: entry ? entry.supportsStreaming : methods.includes('streamGenerateContent') ? true : 'unknown',
    audioCapabilities: entry?.audioCapabilities ?? {
      input: false,
      output: false,
      realtimeLive: false,
      transcription: false,
      tts: false,
    },
    supportsThinking:
      params.apiModel?.thinking !== undefined
        ? params.apiModel.thinking
        : (entry?.supportsThinking ?? 'unknown'),
    pricingStatus: entry?.pricingStatus ?? 'unknown',
    compatibility: {
      compatible: compatibilityReasons.length === 0,
      reasons: compatibilityReasons,
    },
    ...(params.apiModel?.description !== undefined ? { description: params.apiModel.description } : {}),
    ...(params.apiModel?.inputTokenLimit !== undefined
      ? { inputTokenLimit: params.apiModel.inputTokenLimit }
      : entry !== undefined
        ? { inputTokenLimit: entry.inputTokenLimit }
        : {}),
    ...(params.apiModel?.outputTokenLimit !== undefined
      ? { outputTokenLimit: params.apiModel.outputTokenLimit }
      : entry !== undefined
        ? { outputTokenLimit: entry.outputTokenLimit }
        : {}),
    ...(entry?.unifiedContextWindow !== undefined
      ? { unifiedContextWindow: entry.unifiedContextWindow }
      : {}),
    ...(entry?.supportedReasoningEfforts !== undefined
      ? { supportedReasoningEfforts: entry.supportedReasoningEfforts }
      : {}),
    ...(entry?.defaultReasoningEffort !== undefined
      ? { defaultReasoningEffort: entry.defaultReasoningEffort }
      : {}),
    ...(entry?.pricing !== undefined ? { pricing: entry.pricing } : {}),
    ...(entry?.sourceDocs !== undefined ? { sourceDocs: entry.sourceDocs } : {}),
    ...(entry?.verifiedAt !== undefined ? { verifiedAt: entry.verifiedAt } : {}),
    ...(params.availableOnAccount !== undefined
      ? { availableOnAccount: params.availableOnAccount }
      : {}),
  }
}

export function getStaticGeminiCapabilities(modelId: string): ModelCapabilityMetadata | undefined {
  const normalized = normalizeGeminiModelId(modelId)
  if (!GEMINI_CAPABILITY_REGISTRY[normalized]) {
    return undefined
  }
  return buildGeminiModelMetadata({ modelId: normalized })
}
