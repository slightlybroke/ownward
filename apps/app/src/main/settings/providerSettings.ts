import {
  createDefaultRoutingPolicy,
  resolveConfiguredModel,
  type BillingTierDeclaration,
  type CredentialStatus,
  type IntelligenceMode,
  type IntelligenceProvider,
  type ModelCapabilityMetadata,
  type ModelRoutingPolicy,
  type ModelSelectionResolution,
  type ProviderConnectionCheck,
  type ProviderPrivacyNotice,
  type WorkloadRole,
} from '@ownward/core'
import {
  GEMINI_RECOMMENDED_MODELS,
  GeminiProvider,
  getGeminiPrivacyNotice,
  normalizeGeminiModelId,
} from '@ownward/providers'
import type { MainCredentialStore } from '../security/credentialStore'

export interface PersistedProviderSettings {
  readonly mode: IntelligenceMode
  readonly activeProviderId: string
  readonly configuredModels: Readonly<Record<string, string>>
  readonly routingPolicy?: ModelRoutingPolicy
}

export interface ProviderSettingsPersistence {
  get(): PersistedProviderSettings | undefined
  set(next: PersistedProviderSettings): void
}

export interface ProviderSummarySnapshot {
  readonly providerId: string
  readonly displayName: string
  readonly credential: CredentialStatus
  readonly privacyNotice: ProviderPrivacyNotice
  readonly mode: IntelligenceMode
  readonly configuredModel?: string
  readonly recommendedModels: readonly string[]
  readonly routingPolicy: ModelRoutingPolicy
}

const DEFAULT_SETTINGS: PersistedProviderSettings = {
  mode: 'balanced',
  activeProviderId: 'gemini',
  configuredModels: {
    gemini: GEMINI_RECOMMENDED_MODELS[0] ?? 'gemini-4-hydrogen',
  },
}

/**
 * Coordinates BYOK credentials, intelligence modes, dynamic model discovery,
 * and model explorer preferences inside the trusted Main process.
 */
export class ProviderSettingsService {
  private readonly geminiProvider: GeminiProvider

  constructor(
    private readonly credentialStore: MainCredentialStore,
    private readonly persistence: ProviderSettingsPersistence,
    geminiProvider?: GeminiProvider,
  ) {
    this.geminiProvider =
      geminiProvider ??
      new GeminiProvider({
        getApiKey: () => this.credentialStore.getSecret('gemini'),
      })
  }

  getSettings(): PersistedProviderSettings {
    return this.persistence.get() ?? DEFAULT_SETTINGS
  }

  getProvider(providerId: string): IntelligenceProvider | undefined {
    return providerId === 'gemini' ? this.geminiProvider : undefined
  }

  getSummary(providerId = 'gemini'): ProviderSummarySnapshot {
    const settings = this.getSettings()
    const credential = this.credentialStore.getStatus(providerId)
    const configuredModel = settings.configuredModels[providerId]
    const activeDefault = configuredModel ?? GEMINI_RECOMMENDED_MODELS[0] ?? 'gemini-4-hydrogen'
    const routingPolicy =
      settings.routingPolicy ?? createDefaultRoutingPolicy(activeDefault, settings.mode)

    return {
      providerId,
      displayName: 'Google Gemini',
      credential,
      privacyNotice: getGeminiPrivacyNotice(credential.billingTier),
      mode: settings.mode,
      recommendedModels: GEMINI_RECOMMENDED_MODELS,
      routingPolicy,
      ...(configuredModel !== undefined ? { configuredModel } : {}),
    }
  }

  connectCredential(params: {
    readonly providerId: string
    readonly apiKey: string
    readonly billingTier?: BillingTierDeclaration
  }): CredentialStatus {
    return this.credentialStore.setCredential(params)
  }

  setBillingTier(providerId: string, billingTier: BillingTierDeclaration): CredentialStatus {
    return this.credentialStore.updateBillingTier(providerId, billingTier)
  }

  removeCredential(providerId: string): CredentialStatus {
    return this.credentialStore.removeCredential(providerId)
  }

  async testConnection(providerId = 'gemini'): Promise<ProviderConnectionCheck> {
    const provider = this.getProvider(providerId)
    if (!provider?.validateConnection) {
      return {
        ok: false,
        providerId,
        errorCode: 'provider_error',
        message: `Provider "${providerId}" is not registered.`,
      }
    }
    return provider.validateConnection()
  }

  async discoverModels(params?: {
    readonly providerId?: string
    readonly refresh?: boolean
  }): Promise<readonly ModelCapabilityMetadata[]> {
    const providerId = params?.providerId ?? 'gemini'
    const provider = this.getProvider(providerId)
    if (!provider?.listModels) {
      return []
    }
    return provider.listModels({
      ...(params?.refresh !== undefined ? { refresh: params.refresh } : {}),
    })
  }

  setIntelligenceMode(mode: IntelligenceMode): ProviderSummarySnapshot {
    const current = this.getSettings()
    const configuredModel =
      current.configuredModels[current.activeProviderId] ??
      GEMINI_RECOMMENDED_MODELS[0] ??
      'gemini-4-hydrogen'

    this.persistence.set({
      ...current,
      mode,
      routingPolicy: createDefaultRoutingPolicy(configuredModel, mode),
    })
    return this.getSummary(current.activeProviderId)
  }

  selectModel(providerId: string, modelId: string): ProviderSummarySnapshot {
    const normalized = normalizeGeminiModelId(modelId)
    const current = this.getSettings()
    const nextConfigured = { ...current.configuredModels, [providerId]: normalized }

    this.persistence.set({
      ...current,
      configuredModels: nextConfigured,
      routingPolicy: createDefaultRoutingPolicy(normalized, current.mode),
    })
    return this.getSummary(providerId)
  }

  restoreRecommendedDefaults(providerId = 'gemini'): ProviderSummarySnapshot {
    const current = this.getSettings()
    const defaultModel = GEMINI_RECOMMENDED_MODELS[0] ?? 'gemini-4-hydrogen'
    const nextConfigured = { ...current.configuredModels, [providerId]: defaultModel }

    this.persistence.set({
      ...current,
      mode: 'balanced',
      configuredModels: nextConfigured,
      routingPolicy: createDefaultRoutingPolicy(defaultModel, 'balanced'),
    })
    return this.getSummary(providerId)
  }

  async resolveModelForStage(params?: {
    readonly providerId?: string
    readonly role?: WorkloadRole
    readonly refreshDiscovery?: boolean
  }): Promise<ModelSelectionResolution> {
    const providerId = params?.providerId ?? 'gemini'
    const settings = this.getSettings()
    const available = await this.discoverModels({
      providerId,
      ...(params?.refreshDiscovery !== undefined ? { refresh: params.refreshDiscovery } : {}),
    })

    const configuredModel = settings.configuredModels[providerId]
    return resolveConfiguredModel({
      preference: {
        providerId,
        mode: settings.mode,
        ...(configuredModel !== undefined ? { configuredModel } : {}),
        ...(settings.routingPolicy !== undefined ? { routingPolicy: settings.routingPolicy } : {}),
      },
      recommendedModels: GEMINI_RECOMMENDED_MODELS,
      availableModels: available,
      ...(params?.role !== undefined ? { role: params.role } : {}),
    })
  }
}
