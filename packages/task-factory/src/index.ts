/**
 * @ownward/task-factory — public API
 *
 * The Coding Task Factory generates Harbor-compliant task packages from
 * a source repository at a pinned baseline commit. It is runnable via
 * the CLI without requiring Electron or the desktop application.
 */

export type {
  CandidateOutcomeClassification,
  DiscoveredCandidateRecord,
  ExecutionBackend,
  GeneratedTask,
  TaskDiversityReport,
  TaskFactoryInput,
  TaskFactoryOutput,
  TaskFactoryProgressEvent,
  TaskFactoryStageName,
  TaskProvenance,
  TaskStageProvenance,
} from './types/task'
export {
  verifyGeneratedTestsLocally,
  DEFAULT_PINNED_NODE_IMAGE,
  buildHarborTaskSpec,
  generateVerifiedPatchFromUpdates,
  type FileUpdate,
} from './pipeline/packaging'
export {
  runAgentReferenceImplementationRole,
  runAgentTestAuthoringRole,
  type AgentRoleOutcome,
} from './pipeline/agentStages'
export { TaskFactory, type TaskFactoryDependencies } from './pipeline/factory'
export {
  TaskCheckpointStore,
  canonicalHash,
  createStageEnvelope,
  invalidateCandidateDownstream,
  invalidateCandidateStageAudited,
  isEnvelopeReusable,
  type CandidateCheckpoint,
  type CheckpointStageId,
  type CheckpointState,
  type StageEnvelope,
} from './pipeline/checkpoints'
export {
  classifyHarborValidationFailure,
  type ClassifiedTaskFailure,
  type TaskFailureCategory,
} from './pipeline/classifier'
export { evaluateTaskDiversity, selectDiverseCandidates } from './pipeline/diversity'
export {
  extractProposedFeatureSymbols,
  verifyCandidateBaselineNovelty,
  type NoveltyEvidenceMatch,
  type NoveltyVerificationResult,
} from './pipeline/novelty'
export {
  resolveGroundedRegressionTests,
} from './pipeline/packaging'
export {
  applyAstAnchorEdits,
  discoverSourceAnchors,
  validateTypeScriptSyntax,
  type AstAnchorEdit,
  type AstAnchorKind,
  type AstEditOperation,
  type SourceAnchor,
} from './pipeline/astEditor'
export {
  runBaselineBehavioralCheck,
  runVerifierPreflight,
  type BaselineBehaviorCheckResult,
  type BaselineBehaviorStatus,
  type VerifierPreflightResult,
} from './pipeline/baselineVerifier'
export {
  formatRepositorySummaryForPrompt,
  inspectRepository,
  isRealPathWithinRoot,
  isSensitiveRepoPath,
  resolveSafeRepoFile,
  type RepoFileEntry,
  type RepositoryCapabilityInventory,
  type RepositorySnapshot,
  type SkippedTestEntry,
  type TodoEntry,
  type WorkspacePackageSummary,
} from './repo/repositoryIntelligence'
