export {
  GeminiProvider,
  type GeminiClientLike,
  type GeminiProviderOptions,
} from './gemini/adapter'
export {
  GeminiModelDiscoveryService,
  getGeminiPrivacyNotice,
  type GeminiModelClientLike,
  type GeminiModelListOutcome,
  type GeminiPagerLike,
} from './gemini/discovery'
export {
  GEMINI_CAPABILITY_REGISTRY,
  GEMINI_RECOMMENDED_MODELS,
  GEMINI_REGISTRY_VERSION,
  GEMINI_VERIFIED_DATE,
  buildGeminiModelMetadata,
  getStaticGeminiCapabilities,
  normalizeGeminiModelId,
  type ApiModelSnapshot,
  type GeminiRegistryEntry,
} from './gemini/registry'
export {
  findWorkspaceLocalDotEnv,
  resolveGeminiCliCredential,
  type CliCredentialResolution,
  type ResolveGeminiCredentialOptions,
} from './gemini/credentials'
export {
  extractRetryAfterMs,
  isAbortLikeError,
  isTimeoutLikeError,
  normalizeGeminiError,
} from './gemini/errors'
