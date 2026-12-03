import { writeFile, mkdir } from 'node:fs/promises'
import { dirname, join, normalize, resolve } from 'node:path'
import type { HarborTaskSpec } from './types'
import { serializeToml } from './toml'

/**
 * Normalizes line endings to LF for Linux container scripts and Dockerfiles.
 */
function toLf(content: string): string {
  return content.replace(/\r\n/g, '\n')
}

/**
 * Ensures a relative path stays within the target directory (prevents traversal).
 */
function safeJoin(baseDir: string, relativePath: string): string {
  const normalized = normalize(relativePath).replace(/^([/\\])+/, '')
  const resolvedBase = resolve(baseDir)
  const resolvedTarget = resolve(resolvedBase, normalized)
  if (
    resolvedTarget !== resolvedBase &&
    !resolvedTarget.startsWith(resolvedBase + '\\') &&
    !resolvedTarget.startsWith(resolvedBase + '/')
  ) {
    throw new Error(`Unsafe relative path outside target directory: ${relativePath}`)
  }
  return resolvedTarget
}

/**
 * HarborTaskPackageWriter
 *
 * Writes a compliant Harbor v0.25.x task package directory from a
 * HarborTaskSpec:
 *
 *   <taskSlug>/
 *     instruction.md
 *     task.toml
 *     environment/
 *       Dockerfile
 *     solution/
 *       solve.sh
 *       solution.patch (or custom filename)
 *       ...extraSolutionFiles
 *     tests/
 *       test.sh
 *       fail_to_pass.json
 *       pass_to_pass.json
 *       ...extraTestFiles
 */
export class HarborTaskPackageWriter {
  constructor(private readonly outputDir: string) {}

  async write(spec: HarborTaskSpec): Promise<string> {
    if (!/^[a-z0-9][a-z0-9-_]*$/.test(spec.taskSlug)) {
      throw new Error(
        `Invalid taskSlug "${spec.taskSlug}": must be lowercase alphanumeric with hyphens or underscores`,
      )
    }

    const taskDir = join(this.outputDir, spec.taskSlug)
    const envDir = join(taskDir, 'environment')
    const solutionDir = join(taskDir, 'solution')
    const testsDir = join(taskDir, 'tests')

    await Promise.all([
      mkdir(taskDir, { recursive: true }),
      mkdir(envDir, { recursive: true }),
      mkdir(solutionDir, { recursive: true }),
      mkdir(testsDir, { recursive: true }),
    ])

    const patchFilename = spec.solutionPatchFilename ?? 'solution.patch'

    const writes: Array<Promise<void>> = [
      writeFile(join(taskDir, 'instruction.md'), toLf(spec.instruction), 'utf8'),
      writeFile(join(taskDir, 'task.toml'), toLf(serializeToml(spec.toml)), 'utf8'),
      writeFile(join(envDir, 'Dockerfile'), toLf(spec.dockerfile), 'utf8'),
      writeFile(join(solutionDir, 'solve.sh'), toLf(spec.solveScript), 'utf8'),
      writeFile(safeJoin(solutionDir, patchFilename), toLf(spec.solutionPatch), 'utf8'),
      writeFile(join(testsDir, 'test.sh'), toLf(spec.testScript), 'utf8'),
      writeFile(
        join(testsDir, 'fail_to_pass.json'),
        JSON.stringify(spec.failToPass, null, 2) + '\n',
        'utf8',
      ),
      writeFile(
        join(testsDir, 'pass_to_pass.json'),
        JSON.stringify(spec.passToPass, null, 2) + '\n',
        'utf8',
      ),
    ]

    if (spec.extraTestFiles) {
      for (const [relPath, content] of Object.entries(spec.extraTestFiles)) {
        const target = safeJoin(testsDir, relPath)
        writes.push(
          mkdir(dirname(target), { recursive: true }).then(() =>
            writeFile(target, toLf(content), 'utf8'),
          ),
        )
      }
    }

    if (spec.extraSolutionFiles) {
      for (const [relPath, content] of Object.entries(spec.extraSolutionFiles)) {
        const target = safeJoin(solutionDir, relPath)
        writes.push(
          mkdir(dirname(target), { recursive: true }).then(() =>
            writeFile(target, toLf(content), 'utf8'),
          ),
        )
      }
    }

    await Promise.all(writes)

    if (process.platform !== 'win32') {
      const { chmod } = await import('node:fs/promises')
      await Promise.all([
        chmod(join(solutionDir, 'solve.sh'), 0o755),
        chmod(join(testsDir, 'test.sh'), 0o755),
      ])
    }

    return taskDir
  }
}
