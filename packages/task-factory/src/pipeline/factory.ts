import type { TaskFactoryInput, TaskFactoryOutput } from '../types/task'

/**
 * TaskFactory
 *
 * Orchestrates the full task generation pipeline:
 * 1. Inspect the repository at the baseline commit.
 * 2. Identify candidate feature areas not present in the baseline.
 * 3. Generate HarborTaskSpec instances via the intelligence provider.
 * 4. Write task packages via HarborTaskPackageWriter.
 * 5. Validate each package via HarborValidator (nop + oracle).
 * 6. Return structured results with evidence.
 *
 * This class is the shared engine used by both the CLI and desktop app.
 * It does NOT contain any Electron, IPC, or UI dependencies.
 */
export class TaskFactory {
  async run(input: TaskFactoryInput): Promise<TaskFactoryOutput> {
    // Implementation is the core hackathon deliverable.
    // Stubbed here to establish the interface and type contracts.
    // The actual generation pipeline will be implemented in the next milestone.
    throw new Error(
      `TaskFactory.run() is not yet implemented. ` +
        `Input received: repo=${input.sourceRepo} commit=${input.baseCommit}`,
    )
  }
}
