import type {
  BillingTierDeclaration,
  CredentialStatus,
  IntelligenceMode,
  ModelCapabilityMetadata,
  ModelRoutingPolicy,
  ModelSelectionResolution,
  ProviderConnectionCheck,
  ProviderPrivacyNotice,
} from '@ownward/core'

/**
 * Shared IPC bridge type contract.
 *
 * This interface is the single source of truth for the renderer-to-main
 * communication surface. Types here must be kept in sync with the preload
 * implementation and the ipcMain handlers in the main process.
 *
 * Security invariant: raw API keys may cross renderer -> main ONLY during
 * connectCredential(), and must NEVER be returned from main -> renderer.
 */

/** Supported host operating system identifiers (matches Node.js process.platform). */
export type HostPlatform =
  | 'aix'
  | 'android'
  | 'darwin'
  | 'freebsd'
  | 'haiku'
  | 'linux'
  | 'openbsd'
  | 'sunos'
  | 'win32'
  | 'cygwin'
  | 'netbsd'

export interface RendererProviderSummary {
  readonly providerId: string
  readonly displayName: string
  readonly credential: CredentialStatus
  readonly privacyNotice: ProviderPrivacyNotice
  readonly mode: IntelligenceMode
  readonly configuredModel?: string
  readonly recommendedModels: readonly string[]
  readonly routingPolicy: ModelRoutingPolicy
}

export interface ProjectAssessmentReport {
  readonly projectPath: string
  readonly projectName: string
  readonly language: string
  readonly packageManager?: string
  readonly testRunner?: string
  readonly actualCommit?: string
  readonly sourceFileCount: number
  readonly testFileCount: number
  readonly discoveredModules: readonly string[]
  readonly verifiedAreas: readonly string[]
  readonly unverifiedOrMissing: readonly string[]
  readonly deploymentReadiness: {
    readonly status: 'needs_verification' | 'ready_for_review'
    readonly summary: string
    readonly blockers: readonly string[]
  }
  readonly voiceBrief?: {
    readonly transcript: string
    readonly recordedAt: string
  }
}

export interface VerificationTaskSummary {
  readonly slug: string
  readonly title: string
  readonly category: string
  readonly validated: boolean
  readonly acceptanceStatus: 'accepted' | 'rejected' | 'pending'
  readonly outcomeClassification?: string
  readonly nopReward?: number
  readonly oracleReward?: number
  readonly regressionPassed?: number
  readonly regressionTotal?: number
  readonly featurePassed?: number
  readonly featureTotal?: number
  readonly summary: string
  readonly packagePath: string
  readonly instructionPreview: string
}

export interface VerificationReportBundle {
  readonly outputDir: string
  readonly runId?: string
  readonly sourceRepo?: string
  readonly baseCommit?: string
  readonly generatedAt?: string
  readonly acceptedCount: number
  readonly rejectedCount: number
  readonly tasks: readonly VerificationTaskSummary[]
}

export interface HarborDoctorSummary {
  readonly harborBin?: string
  readonly harborVersion?: string
  readonly dockerAvailable: boolean
  readonly dockerServerVersion?: string
  readonly errors: readonly string[]
}

export interface TaskFactoryRunConfig {
  readonly repositoryPath: string
  readonly baseCommit: string
  readonly sourceRepo: string
  readonly outputDir: string
  readonly runId: string
  readonly taskCount: number
  readonly maxRequests: number
  readonly maxCostUsd?: number
  readonly maxRepairAttempts?: number
  readonly model?: string
  readonly mode: IntelligenceMode
  readonly resume?: boolean
  readonly skipHarborValidation?: boolean
  readonly explicitlyApproved: boolean
}

export interface TaskFactoryProgressPayload {
  readonly runId: string
  readonly stage: string
  readonly taskSlug?: string
  readonly message: string
  readonly timestamp: string
}

export interface CampaignBudgetSnapshot {
  readonly campaignDir: string
  readonly campaignKey: string
  readonly authorizedCumulativeMaxRequests: number
  readonly requestsUsed: number
  readonly remainingRequests: number
  readonly estimatedCostUsd: number
  readonly authorizedCumulativeMaxCostUsd?: number
  readonly activeLockPresent: boolean
  readonly checkpointExists: boolean
  readonly checkpointRunId?: string
}

export interface TaskFactoryRunSummary {
  readonly runId: string
  readonly status: string
  readonly validatedCount: number
  readonly rejectedCount: number
  readonly resumed: boolean
  readonly outputDir: string
  readonly requestsUsed: number
  readonly estimatedCostUsd: number
  readonly errorMessage?: string
}

export interface RecentProjectRecord {
  readonly path: string
  readonly name: string
  readonly lastOpenedAt: string
}

export interface OwnwardBridge {
  readonly platform: HostPlatform

  readonly app: {
    getVersion(): Promise<string>
  }

  readonly providers: {
    getSummary(providerId?: string): Promise<RendererProviderSummary>
    connectCredential(params: {
      readonly providerId: string
      readonly apiKey: string
      readonly billingTier?: BillingTierDeclaration
    }): Promise<CredentialStatus>
    setBillingTier(params: {
      readonly providerId: string
      readonly billingTier: BillingTierDeclaration
    }): Promise<CredentialStatus>
    removeCredential(providerId: string): Promise<CredentialStatus>
    testConnection(providerId?: string): Promise<ProviderConnectionCheck>
    discoverModels(params?: {
      readonly providerId?: string
      readonly refresh?: boolean
    }): Promise<readonly ModelCapabilityMetadata[]>
    setIntelligenceMode(mode: IntelligenceMode): Promise<RendererProviderSummary>
    selectModel(params: {
      readonly providerId: string
      readonly modelId: string
    }): Promise<RendererProviderSummary>
    restoreRecommendedDefaults(providerId?: string): Promise<RendererProviderSummary>
    resolveModelForStage(params?: {
      readonly providerId?: string
      readonly refreshDiscovery?: boolean
    }): Promise<ModelSelectionResolution>
  }

  readonly projects: {
    pickDirectory(): Promise<string | null>
    inspect(params: {
      readonly projectPath: string
      readonly voiceTranscript?: string
    }): Promise<ProjectAssessmentReport>
    loadVerificationReport(outputDir: string): Promise<VerificationReportBundle>
    getRecent(): Promise<readonly RecentProjectRecord[]>
    saveRecent(params: { readonly path: string; readonly name: string }): Promise<readonly RecentProjectRecord[]>
  }

  readonly harbor: {
    doctor(): Promise<HarborDoctorSummary>
  }

  readonly taskFactory: {
    getBudgetStatus(params: {
      readonly repositoryPath: string
      readonly baseCommit: string
      readonly outputDir?: string
      readonly runId?: string
    }): Promise<CampaignBudgetSnapshot>
    start(config: TaskFactoryRunConfig): Promise<TaskFactoryRunSummary>
    cancel(runId: string): Promise<{ readonly cancelled: boolean }>
    onProgress(listener: (event: TaskFactoryProgressPayload) => void): () => void
  }
}

declare global {
  interface Window {
    ownward: OwnwardBridge
  }
}
