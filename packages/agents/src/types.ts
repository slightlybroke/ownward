export type AgentRole =
  | 'test_authoring'
  | 'reference_implementation'
  | 'diagnostic_readonly'

export type AgentAuthMethod =
  | 'google-oauth-individual'
  | 'gemini-api-key-free-tier'
  | 'vertex-or-paid'
  | 'none'
  | 'unknown'

export interface AgentCapabilities {
  readonly headlessJson: boolean
  readonly streamingJson: boolean
  readonly supportsTurnLimit: boolean
  readonly supportsReadOnlyPlan: boolean
  readonly supportsSandboxFlag: boolean
  readonly supportsToolAllowlist: boolean
  readonly supportsExtensionAllowlist: boolean
  /**
   * True only when the external CLI guarantees a hard cap on internal backend
   * model requests per session; Gemini CLI caps session turns, not internal retries/calls.
   */
  readonly internalModelRequestsEnforceable: boolean
}

export interface AgentSandboxStatus {
  readonly mode: 'docker-container' | 'gemini-docker' | 'windows-native' | 'none'
  readonly verified: boolean
  readonly reason: string
}

export interface AgentEffectiveConfigInfo {
  readonly userAuthType?: string
  readonly googleOAuthActive: boolean
  readonly billingOverageStrategy?: string
  readonly inheritedMcpServers: readonly string[]
  readonly systemSettingsPresent: boolean
  readonly sandbox: AgentSandboxStatus
}

export interface AgentDiscoveryInfo {
  readonly id: string
  readonly displayName: string
  readonly installed: boolean
  readonly executablePath?: string
  readonly version?: string
  readonly minSupportedVersion: string
  readonly versionSupported: boolean
  readonly authReady: boolean
  readonly authMethod: AgentAuthMethod
  readonly authSummary: string
  readonly freeTierSafeguardPassed: boolean
  readonly billingSafeguardNote: string
  readonly effectiveConfig?: AgentEffectiveConfigInfo
  readonly capabilities: AgentCapabilities
  readonly issues: readonly string[]
}

export interface AgentWorkspaceScope {
  readonly role: AgentRole
  /** Optional explicit allowlist of relative file paths/prefixes writable for this role. */
  readonly allowedWritePaths?: readonly string[]
  /** Explicit blocked relative paths (e.g. hidden verifier, ledgers, credentials). */
  readonly blockedPaths?: readonly string[]
  readonly readOnly?: boolean
}

export interface AgentWorkspaceIsolationSpec {
  readonly mode: 'git-worktree-process' | 'docker-container'
  readonly baselineRepoPath: string
  readonly baseCommit: string
  readonly scope: AgentWorkspaceScope
  readonly allowNetwork: boolean
  readonly maxSessionTurns?: number
  readonly geminiUserHome?: string
}

export type AgentApprovalMode = 'plan' | 'auto_edit' | 'default'

export interface AgentProgressEvent {
  readonly timestamp: string
  readonly kind: 'init' | 'message' | 'tool_use' | 'tool_result' | 'error' | 'result'
  readonly toolName?: string
  readonly detail?: string
  readonly status?: string
}

export interface AgentUsageTelemetry {
  readonly reportedModelRequests?: number
  readonly promptTokens?: number
  readonly completionTokens?: number
  readonly thinkingTokens?: number
  readonly cachedTokens?: number
  readonly totalTokens?: number
  readonly modelIds: readonly string[]
  readonly estimatedCostUsd?: number
  readonly pricingStatus: 'known' | 'unknown' | 'not_reported'
}

export type AgentFailureCode =
  | 'agent_not_installed'
  | 'unsupported_version'
  | 'auth_missing'
  | 'billing_safeguard_blocked'
  | 'sandbox_error'
  | 'timeout'
  | 'cancelled'
  | 'turn_limit_exceeded'
  | 'rate_limited'
  | 'quota_exhausted'
  | 'scope_violation'
  | 'execution_failed'

export interface AgentExecutionRequest {
  readonly role: AgentRole
  readonly prompt: string
  readonly workingDir: string
  readonly model?: string
  readonly maxTurns?: number
  readonly timeoutMs?: number
  readonly readOnly?: boolean
  readonly approvalMode?: AgentApprovalMode
  readonly jsonSchema?: string
  readonly allowedTools?: readonly string[]
  readonly sandbox?: boolean | 'docker' | 'docker-container' | 'podman' | 'sandbox-exec' | 'windows-native'
  readonly preferredAuthMethod?: 'google-oauth-individual' | 'gemini-api-key-free-tier'
  readonly geminiHomeDir?: string
  /** Allow explicit Vertex/Cloud billing env vars; MUST stay false for $0 Free Tier policy. */
  readonly allowPaidBillingEnv?: boolean
  readonly envOverrides?: Readonly<Record<string, string | undefined>>
  readonly signal?: AbortSignal
  readonly onProgress?: (event: AgentProgressEvent) => void
}

export interface AgentExecutionError {
  readonly code: AgentFailureCode
  readonly message: string
  readonly retryable: boolean
}

export interface AgentExecutionResult {
  readonly agentId: string
  readonly version?: string
  readonly sessionId?: string
  readonly reportedModels: readonly string[]
  readonly status: 'succeeded' | 'failed' | 'timeout' | 'cancelled' | 'turn_limit_exceeded'
  readonly summaryText: string
  readonly toolEvents: readonly AgentProgressEvent[]
  readonly changedFiles: readonly string[]
  readonly durationMs: number
  readonly exitCode: number | null
  readonly usage: AgentUsageTelemetry
  readonly error?: AgentExecutionError
}

export interface AgentDiscoverOptions {
  readonly executableOverride?: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly geminiHomeDir?: string
  readonly preferredAuthMethod?: 'google-oauth-individual' | 'gemini-api-key-free-tier'
  readonly requireBillingNever?: boolean
  readonly allowPaidBillingEnv?: boolean
}

export interface CodingAgentAdapter {
  readonly id: string
  readonly displayName: string
  discover(options?: AgentDiscoverOptions): Promise<AgentDiscoveryInfo>
  execute(request: AgentExecutionRequest): Promise<AgentExecutionResult>
}
