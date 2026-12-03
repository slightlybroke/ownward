import {
  NormalizedProviderError,
  type IntelligenceMode,
  type ModelCapabilityMetadata,
  type ReasoningAdjustment,
  type ReasoningEffort,
  type WorkloadRole,
} from './types'

export interface IntelligenceModeProfile {
  readonly mode: IntelligenceMode
  readonly label: string
  readonly summary: string
  readonly defaultMaxRequestsPerTask: number
  readonly defaultMaxRepairAttempts: number
  readonly defaultMaxOutputTokens: number
  readonly compactMaxOutputTokens: number
  readonly contextScope: 'focused' | 'standard' | 'wide'
  readonly roleReasoning: Readonly<Record<WorkloadRole, ReasoningEffort>>
}

export const DEFAULT_BALANCED_MAX_REQUESTS = 15
export const DEFAULT_BALANCED_MAX_REPAIR_ATTEMPTS = 2
export const DEFAULT_BALANCED_MAX_OUTPUT_TOKENS = 65_536
export const DEFAULT_COMPACT_OUTPUT_TOKENS = 8_192

export const INTELLIGENCE_MODE_PROFILES: Readonly<Record<IntelligenceMode, IntelligenceModeProfile>> = {
  quick: {
    mode: 'quick',
    label: 'Quick',
    summary: 'Lower reasoning effort, focused repository context, and one bounded repair attempt.',
    defaultMaxRequestsPerTask: 10,
    defaultMaxRepairAttempts: 1,
    defaultMaxOutputTokens: 16_384,
    compactMaxOutputTokens: 4_096,
    contextScope: 'focused',
    roleReasoning: {
      business_conversation: 'low',
      repository_discovery: 'low',
      feature_planning: 'low',
      requirements_generation: 'low',
      test_generation: 'low',
      reference_implementation: 'low',
      critical_review: 'low',
      repair: 'low',
      plain_language_explanation: 'low',
      deployment_guidance: 'low',
    },
  },
  balanced: {
    mode: 'balanced',
    label: 'Balanced',
    summary: 'Medium reasoning for discovery/requirements, high reasoning for code/tests, and two bounded repair attempts.',
    defaultMaxRequestsPerTask: DEFAULT_BALANCED_MAX_REQUESTS,
    defaultMaxRepairAttempts: DEFAULT_BALANCED_MAX_REPAIR_ATTEMPTS,
    defaultMaxOutputTokens: DEFAULT_BALANCED_MAX_OUTPUT_TOKENS,
    compactMaxOutputTokens: DEFAULT_COMPACT_OUTPUT_TOKENS,
    contextScope: 'standard',
    roleReasoning: {
      business_conversation: 'medium',
      repository_discovery: 'medium',
      feature_planning: 'medium',
      requirements_generation: 'medium',
      test_generation: 'medium',
      reference_implementation: 'high',
      critical_review: 'medium',
      repair: 'high',
      plain_language_explanation: 'low',
      deployment_guidance: 'medium',
    },
  },
  thorough: {
    mode: 'thorough',
    label: 'Thorough',
    summary: 'High or extra-high reasoning when supported, wider relevant repository context, and three bounded repair attempts.',
    defaultMaxRequestsPerTask: 20,
    defaultMaxRepairAttempts: 3,
    defaultMaxOutputTokens: 32_768,
    compactMaxOutputTokens: 8_192,
    contextScope: 'wide',
    roleReasoning: {
      business_conversation: 'medium',
      repository_discovery: 'high',
      feature_planning: 'high',
      requirements_generation: 'high',
      test_generation: 'high',
      reference_implementation: 'xhigh',
      critical_review: 'xhigh',
      repair: 'xhigh',
      plain_language_explanation: 'medium',
      deployment_guidance: 'high',
    },
  },
}

const EFFORT_ORDER: readonly ReasoningEffort[] = ['minimal', 'low', 'medium', 'high', 'xhigh']

export function getModeProfile(mode: IntelligenceMode): IntelligenceModeProfile {
  return INTELLIGENCE_MODE_PROFILES[mode]
}

export function defaultReasoningForStage(mode: IntelligenceMode, role?: WorkloadRole): ReasoningEffort {
  const profile = getModeProfile(mode)
  if (!role) {
    return mode === 'quick' ? 'low' : mode === 'thorough' ? 'high' : 'medium'
  }
  return profile.roleReasoning[role]
}

/**
 * Validates requested reasoning effort against known model capabilities.
 * Never silently downgrades unless `allowFallback` is true, and always surfaces
 * a visible adjustment record when fallback occurs.
 */
export function resolveStageReasoningEffort(params: {
  readonly requested?: ReasoningEffort
  readonly capabilities?: ModelCapabilityMetadata
  readonly providerId: string
  readonly modelId: string
  readonly allowFallback?: boolean
}): ReasoningAdjustment {
  const { requested, capabilities, providerId, modelId, allowFallback = false } = params
  if (!requested) {
    return { adjusted: false }
  }

  if (!capabilities || capabilities.supportsThinking === 'unknown') {
    return {
      requested,
      effective: requested,
      adjusted: false,
      note: `Reasoning support for "${modelId}" is undocumented; passing requested effort "${requested}".`,
    }
  }

  if (!capabilities.supportsThinking) {
    if (!allowFallback) {
      throw new NormalizedProviderError({
        code: 'invalid_request',
        providerId,
        retryable: false,
        message: `Model "${modelId}" does not support configurable reasoning ("${requested}"). Enable explicit fallback or pick a reasoning model.`,
      })
    }
    return {
      requested,
      adjusted: true,
      note: `Model "${modelId}" does not support thinking; omitted reasoning effort "${requested}".`,
    }
  }

  const supported = capabilities.supportedReasoningEfforts
  if (!supported || supported.length === 0 || supported.includes(requested)) {
    return {
      requested,
      effective: requested,
      adjusted: false,
    }
  }

  if (!allowFallback) {
    throw new NormalizedProviderError({
      code: 'invalid_request',
      providerId,
      retryable: false,
      message: `Model "${modelId}" does not support reasoning effort "${requested}" (supported: ${supported.join(', ')}).`,
    })
  }

  const reqIdx = EFFORT_ORDER.indexOf(requested)
  // Pick closest supported effort (preferring nearest downward match first, then lowest supported)
  let fallback: ReasoningEffort | undefined
  for (let i = reqIdx - 1; i >= 0; i--) {
    const candidate = EFFORT_ORDER[i]
    if (candidate && supported.includes(candidate)) {
      fallback = candidate
      break
    }
  }
  if (!fallback) {
    fallback = supported[0]
  }

  return {
    requested,
    ...(fallback !== undefined ? { effective: fallback } : {}),
    adjusted: true,
    note: `Model "${modelId}" does not support "${requested}"; adjusted to "${fallback}".`,
  }
}
