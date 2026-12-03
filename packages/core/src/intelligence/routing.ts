import type {
  IntelligenceMode,
  ModelCapabilityMetadata,
  ModelRoutingPolicy,
  WorkloadRole,
} from './types'
import { defaultReasoningForStage } from './modes'

export interface ModelPreferenceConfig {
  readonly providerId: string
  readonly configuredModel?: string
  readonly mode: IntelligenceMode
  readonly routingPolicy?: ModelRoutingPolicy
}

export type ModelSelectionResolution =
  | {
      readonly status: 'ready'
      readonly modelId: string
      readonly source: 'configured' | 'recommended' | 'role_override'
      readonly capabilities?: ModelCapabilityMetadata
    }
  | {
      readonly status: 'confirmation_required'
      readonly unavailableModel: string
      readonly reason: string
      readonly compatibleAlternatives: readonly ModelCapabilityMetadata[]
    }

/**
 * Resolves the model for a run or stage without silently mutating the user's
 * configured model if it is unavailable on the connected account.
 */
export function resolveConfiguredModel(params: {
  readonly preference: ModelPreferenceConfig
  readonly recommendedModels: readonly string[]
  readonly availableModels: readonly ModelCapabilityMetadata[]
  readonly role?: WorkloadRole
}): ModelSelectionResolution {
  const { preference, recommendedModels, availableModels, role } = params
  const byId = new Map<string, ModelCapabilityMetadata>()
  for (const m of availableModels) {
    byId.set(m.normalizedId, m)
    byId.set(m.id, m)
  }

  const compatibleAlternatives = availableModels.filter((m) => m.compatibility.compatible)

  const roleOverride = role ? preference.routingPolicy?.roleModels?.[role] : undefined
  const requested = roleOverride ?? preference.configuredModel

  if (requested) {
    const found = byId.get(requested)
    if (found && found.compatibility.compatible) {
      return {
        status: 'ready',
        modelId: found.normalizedId,
        source: roleOverride ? 'role_override' : 'configured',
        capabilities: found,
      }
    }
    const reason = found
      ? `Model "${requested}" is incompatible (${found.compatibility.reasons.join('; ')}).`
      : `Model "${requested}" is not available on the connected "${preference.providerId}" account.`
    return {
      status: 'confirmation_required',
      unavailableModel: requested,
      reason,
      compatibleAlternatives,
    }
  }

  // Prefer recommended model list in priority order if present on account
  for (const candidateId of recommendedModels) {
    const match = byId.get(candidateId)
    if (match && match.compatibility.compatible) {
      return {
        status: 'ready',
        modelId: match.normalizedId,
        source: 'recommended',
        capabilities: match,
      }
    }
  }

  if (compatibleAlternatives.length > 0) {
    const primaryRecommendation = recommendedModels[0] ?? 'recommended model'
    return {
      status: 'confirmation_required',
      unavailableModel: primaryRecommendation,
      reason: `None of the default recommended models (${recommendedModels.join(', ')}) appeared in the account model list.`,
      compatibleAlternatives,
    }
  }

  return {
    status: 'confirmation_required',
    unavailableModel: recommendedModels[0] ?? 'default',
    reason: 'No compatible text/structured generation models were found in the account model list.',
    compatibleAlternatives: [],
  }
}

export function createDefaultRoutingPolicy(
  defaultModel: string,
  mode: IntelligenceMode,
): ModelRoutingPolicy {
  return {
    defaultModel,
    roleReasoning: {
      business_conversation: defaultReasoningForStage(mode, 'business_conversation'),
      repository_discovery: defaultReasoningForStage(mode, 'repository_discovery'),
      feature_planning: defaultReasoningForStage(mode, 'feature_planning'),
      requirements_generation: defaultReasoningForStage(mode, 'requirements_generation'),
      test_generation: defaultReasoningForStage(mode, 'test_generation'),
      reference_implementation: defaultReasoningForStage(mode, 'reference_implementation'),
      critical_review: defaultReasoningForStage(mode, 'critical_review'),
      repair: defaultReasoningForStage(mode, 'repair'),
      plain_language_explanation: defaultReasoningForStage(mode, 'plain_language_explanation'),
      deployment_guidance: defaultReasoningForStage(mode, 'deployment_guidance'),
    },
  }
}
