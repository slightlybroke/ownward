/**
 * @ownward/task-factory â€” public API
 *
 * The Coding Task Factory generates Harbor-compliant task packages from
 * a source repository at a pinned baseline commit. It is runnable via
 * the CLI without requiring Electron or the desktop application.
 */

export type { TaskFactoryInput, TaskFactoryOutput, GeneratedTask } from './types/task'
export { TaskFactory } from './pipeline/factory'
