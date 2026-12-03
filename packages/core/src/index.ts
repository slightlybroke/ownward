/**
 * @ownward/core — public API surface
 *
 * This package contains the shared intelligence engine, project context
 * management, budget tracking, and voice abstraction that powers both the
 * Electron desktop application and the CLI task-factory runner.
 *
 * Import only from this index to prevent internal module coupling.
 */

// Intelligence provider abstraction
export {
  NormalizedProviderError,
  isTransientProviderFailureCode,
  type AudioCapabilityProfile,
  type CompletionRequest,
  type CompletionResponse,
  type CompletionStreamChunk,
  type FinishReason,
  type IntelligenceMode,
  type IntelligenceProvider,
  type ModelCapabilityMetadata,
  type ModelLifecycleStatus,
  type ModelPricingTier,
  type ModelRoutingPolicy,
  type ProviderConnectionCheck,
  type ProviderErrorCode,
  type ReasoningAdjustment,
  type ReasoningEffort,
  type RetryPolicy,
  type StructuredSchemaSpec,
  type ToolCall,
  type ToolDefinition,
  type UsageTelemetry,
  type WorkloadRole,
} from './intelligence/types'
export { IntelligenceProviderRegistry } from './intelligence/registry'
export {
  DEFAULT_BALANCED_MAX_OUTPUT_TOKENS,
  DEFAULT_BALANCED_MAX_REPAIR_ATTEMPTS,
  DEFAULT_BALANCED_MAX_REQUESTS,
  DEFAULT_COMPACT_OUTPUT_TOKENS,
  INTELLIGENCE_MODE_PROFILES,
  defaultReasoningForStage,
  getModeProfile,
  resolveStageReasoningEffort,
  type IntelligenceModeProfile,
} from './intelligence/modes'
export {
  ExecutionBudgetTracker,
  type BudgetLedgerEntry,
  type ExecutionBudgetLimits,
  type ExecutionBudgetSnapshot,
  type PriorBudgetAccounting,
} from './intelligence/budget'
export type {
  CampaignAllowanceExtension,
  CampaignLedgerState,
  CampaignLockHandle,
  CampaignLockRecord,
  CampaignReservationRecord,
  CampaignReservationState,
  DurableCampaignLedgerHandle,
} from './intelligence/campaignTypes'
export {
  createStructuredSpec,
  parseAndValidateStructuredOutput,
} from './intelligence/schema'
export {
  createDefaultRoutingPolicy,
  resolveConfiguredModel,
  type ModelPreferenceConfig,
  type ModelSelectionResolution,
} from './intelligence/routing'

// Credentials and privacy metadata
export {
  maskApiKey,
  redactSensitiveText,
  type BillingTierDeclaration,
  type CredentialSource,
  type CredentialStatus,
  type ProviderPrivacyNotice,
} from './credentials/types'

// Project context
export type { ProjectContext, ProjectMetadata } from './project/types'

// Voice abstraction
export type { SpeechRecognizer, SpeechSynthesizer } from './voice/types'
