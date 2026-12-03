/**
 * @ownward/agents — Coding Agent Execution Gateway
 *
 * Coordinates provider-independent coding-agent adapters (starting with
 * headless Gemini CLI), isolated disposable workspaces, deterministic Git
 * patch capture, and role separation without trusting agent self-reports.
 */
export {
  type AgentApprovalMode,
  type AgentAuthMethod,
  type AgentCapabilities,
  type AgentDiscoverOptions,
  type AgentDiscoveryInfo,
  type AgentEffectiveConfigInfo,
  type AgentExecutionError,
  type AgentExecutionRequest,
  type AgentExecutionResult,
  type AgentFailureCode,
  type AgentProgressEvent,
  type AgentRole,
  type AgentSandboxStatus,
  type AgentUsageTelemetry,
  type AgentWorkspaceIsolationSpec,
  type AgentWorkspaceScope,
  type CodingAgentAdapter,
} from './types'
export { CodingAgentRegistry } from './registry'
export {
  AGY_CLI_CAPABILITIES,
  AGY_CLI_MIN_VERSION,
  AgyCliAdapter,
} from './agyCli'
export {
  GEMINI_CLI_CAPABILITIES,
  GEMINI_CLI_MIN_VERSION,
  GeminiCliAdapter,
  buildGeminiCliArgs,
  isVersionAtLeast,
  parseGeminiCliOutput,
  parseSemverTuple,
  type AgentExecFileFn,
  type AgentSpawnFn,
  type GeminiCliAdapterOptions,
} from './geminiCli'
export {
  buildHardenedDockerRunArgs,
  buildScopedAgentEnv,
  captureAndVerifyWorkspaceChanges,
  createIsolatedAgentWorkspace,
  isSensitiveOrForbiddenRepoPath,
  isTestOrVerifierPath,
  killProcessTree,
  normalizeRepoRelativePath,
  verifyPatchAppliesInFreshWorktree,
  type CapturedWorkspaceChanges,
  type IsolatedAgentWorkspace,
} from './workspace'
