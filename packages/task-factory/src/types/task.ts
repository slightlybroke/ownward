/**
 * Task factory domain types.
 *
 * These types represent Ownward's internal view of a task before it is
 * serialized into a Harbor task package. They are provider-agnostic and
 * version-agnostic with respect to Harbor.
 */

export interface TaskFactoryInput {
  /** Absolute path to the local clone of the source repository. */
  readonly repositoryPath: string
  /** Full 40-character commit SHA to use as the baseline. */
  readonly baseCommit: string
  /** Source repository in "org/repo" format, e.g. "colinhacks/zod" */
  readonly sourceRepo: string
  /** Number of distinct tasks to generate. Minimum: 5 per hackathon spec. */
  readonly taskCount: number
  /** Where to write the generated task packages. */
  readonly outputDir: string
  /** Intelligence provider to use for generation. */
  readonly providerId: string
}

export interface GeneratedTask {
  /** Stable slug used as the task directory name. */
  readonly slug: string
  /** Short human-readable description. */
  readonly title: string
  /** Complete feature specification presented to the evaluated agent. */
  readonly featureSpec: string
  /**
   * Which existing behaviors this task exercises.
   * Used to construct fail_to_pass and pass_to_pass lists.
   */
  readonly affectedBehaviors: readonly string[]
  /** Whether this task has passed both harbor nop and oracle checks. */
  readonly validated: boolean
  /** Absolute path to the written task package directory, if written. */
  readonly packagePath?: string
}

export interface TaskFactoryOutput {
  readonly sourceRepo: string
  readonly baseCommit: string
  readonly tasks: readonly GeneratedTask[]
  readonly generatedAt: string
  /** Summary of tasks that passed validation */
  readonly validatedCount: number
}
