import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { HarborValidationResult, HarborRunMode } from './types'

const execFileAsync = promisify(execFile)

/**
 * HarborValidator
 *
 * Executes harbor run commands against a task package directory and
 * returns structured validation results.
 *
 * Requirements from the hackathon spec:
 * - nop run:    agent does nothing; reward expected = 0.0
 * - oracle run: agent applies solution; reward expected = 1.0
 *
 * harbor CLI must be on PATH: pip install "harbor==0.25.*"
 */
export class HarborValidator {
  constructor(private readonly outputBaseDir: string) {}

  async validate(taskDir: string, mode: HarborRunMode): Promise<HarborValidationResult> {
    const taskSlug = taskDir.split('/').at(-1) ?? taskDir.split('\\').at(-1) ?? taskDir
    const outDir = `${this.outputBaseDir}/${taskSlug}-${mode}-${Date.now()}`

    const args = [
      'run',
      '-p', taskDir,
      '-a', mode,
      '-k', '1',
      '-o', outDir,
      '--no-delete',
      '-y',
    ]

    let stdout = ''
    let stderr = ''
    let exitCode: number | null = null

    try {
      const result = await execFileAsync('harbor', args, {
        timeout: 300_000, // 5 minute hard limit
        maxBuffer: 10 * 1024 * 1024,
      })
      stdout = result.stdout
      stderr = result.stderr
      exitCode = 0
    } catch (err) {
      const execErr = err as NodeJS.ErrnoException & {
        stdout?: string
        stderr?: string
        code?: number
      }
      stdout = execErr.stdout ?? ''
      stderr = execErr.stderr ?? ''
      exitCode = execErr.code ?? null
    }

    const reward = parseReward(stdout + stderr)

    return {
      mode,
      taskSlug,
      reward,
      passed: validateReward(mode, reward),
      exitCode,
      stdout,
      stderr,
      ranAt: new Date().toISOString(),
    }
  }

  async runBothChecks(taskDir: string): Promise<[HarborValidationResult, HarborValidationResult]> {
    // Run sequentially â€” Docker resource contention makes parallel runs unreliable
    const nop = await this.validate(taskDir, 'nop')
    const oracle = await this.validate(taskDir, 'oracle')
    return [nop, oracle]
  }
}

function parseReward(output: string): number | null {
  // Harbor writes reward to /logs/verifier/reward.txt inside the container
  // and echoes it to stdout in a recognizable format
  const match = /reward[:\s]+([0-9]+(?:\.[0-9]+)?)/i.exec(output)
  if (match?.[1] !== undefined) {
    return parseFloat(match[1])
  }
  return null
}

function validateReward(mode: HarborRunMode, reward: number | null): boolean {
  if (reward === null) return false
  if (mode === 'nop') return reward === 0.0
  if (mode === 'oracle') return reward === 1.0
  return false
}
