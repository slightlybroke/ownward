/**
 * @ownward/harbor — Harbor v0.25.x integration
 *
 * This package owns the Harbor task package specification, generation,
 * reward computation, and validation execution.
 *
 * Version constraint: harbor==0.25.*
 * Install: pip install "harbor==0.25.*"
 */

export type {
  HarborTaskSpec,
  HarborTaskToml,
  HarborTaskMetadata,
  HarborValidationResult,
  HarborValidationReport,
  HarborValidationStatus,
  HarborEnvironmentDiagnostics,
  HarborLintFinding,
  HarborRunMode,
  HarborNetworkMode,
  HarborVerifierMode,
} from './types'
export { HARBOR_SCHEMA_VERSION } from './types'
export { HarborTaskPackageWriter } from './writer'
export { HarborValidator, redactSecrets, resolveHarborBinary } from './validator'
export { computeHackathonReward } from './reward'
export type { RewardInput } from './reward'
export { serializeToml } from './toml'
