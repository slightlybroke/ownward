/**
 * @ownward/core â€” public API surface
 *
 * This package contains the shared intelligence engine, project context
 * management, and voice abstraction that powers both the Electron desktop
 * application and the CLI task-factory runner.
 *
 * Import only from this index to prevent internal module coupling.
 */

// Intelligence provider abstraction
export type { IntelligenceProvider, IntelligenceMode, CompletionRequest, CompletionResponse } from './intelligence/types'
export { IntelligenceProviderRegistry } from './intelligence/registry'

// Project context
export type { ProjectContext, ProjectMetadata } from './project/types'

// Voice abstraction
export type { SpeechRecognizer, SpeechSynthesizer } from './voice/types'
