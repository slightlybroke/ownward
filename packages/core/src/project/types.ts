/**
 * Project context type contracts.
 */

export interface ProjectMetadata {
  /** Absolute path to the project root on the local filesystem. */
  readonly rootPath: string
  /** User-supplied display name for this project. */
  readonly displayName: string
  /** ISO 8601 date string when the project was first opened in Ownward. */
  readonly addedAt: string
  /** ISO 8601 date string of the last time Ownward inspected this project. */
  readonly lastInspectedAt?: string
}

export interface ProjectContext {
  readonly metadata: ProjectMetadata
  /**
   * Technology stack detected from the repository.
   * Values are human-readable labels, not version strings.
   */
  readonly detectedTechnologies: readonly string[]
  /**
   * Business objectives stated by the user via voice or text.
   * Never inferred silently from source code.
   */
  readonly statedObjectives: readonly string[]
  /**
   * Observations derived from repository inspection.
   * Kept separate from user-stated requirements.
   */
  readonly repositoryObservations: readonly string[]
}
