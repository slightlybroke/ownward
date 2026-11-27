import { writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { HarborTaskSpec } from './types'
import { serializeToml } from './toml'

/**
 * HarborTaskPackageWriter
 *
 * Writes a compliant Harbor v0.25.x task package directory from an
 * HarborTaskSpec. The resulting directory structure is:
 *
 *   <taskSlug>/
 *     instruction.md
 *     task.toml
 *     environment/
 *       Dockerfile
 *     solution/
 *       solve.sh
 *     tests/
 *       test.sh
 *       fail_to_pass.json
 *       pass_to_pass.json
 */
export class HarborTaskPackageWriter {
  constructor(private readonly outputDir: string) {}

  async write(spec: HarborTaskSpec): Promise<string> {
    const taskDir = join(this.outputDir, spec.taskSlug)
    const envDir = join(taskDir, 'environment')
    const solutionDir = join(taskDir, 'solution')
    const testsDir = join(taskDir, 'tests')

    await mkdir(taskDir, { recursive: true })
    await mkdir(envDir, { recursive: true })
    await mkdir(solutionDir, { recursive: true })
    await mkdir(testsDir, { recursive: true })

    await Promise.all([
      writeFile(join(taskDir, 'instruction.md'), spec.instruction, 'utf8'),
      writeFile(join(taskDir, 'task.toml'), serializeToml(spec.toml), 'utf8'),
      writeFile(join(envDir, 'Dockerfile'), spec.dockerfile, 'utf8'),
      writeFile(join(solutionDir, 'solve.sh'), spec.solveScript, 'utf8'),
      writeFile(join(testsDir, 'test.sh'), spec.testScript, 'utf8'),
      writeFile(
        join(testsDir, 'fail_to_pass.json'),
        JSON.stringify(spec.failToPass, null, 2),
        'utf8',
      ),
      writeFile(
        join(testsDir, 'pass_to_pass.json'),
        JSON.stringify(spec.passToPass, null, 2),
        'utf8',
      ),
    ])

    // Apply executable permissions to shell scripts on POSIX systems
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
