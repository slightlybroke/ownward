import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import type {
  AgentCapabilities,
  AgentDiscoverOptions,
  AgentDiscoveryInfo,
  AgentExecutionRequest,
  AgentExecutionResult,
  AgentUsageTelemetry,
  CodingAgentAdapter,
} from './types'
import { isVersionAtLeast } from './geminiCli'
import { buildScopedAgentEnv, killProcessTree } from './workspace'

const execFileAsync = promisify(execFile)

export const AGY_CLI_MIN_VERSION = '1.5.0'

export const AGY_CLI_CAPABILITIES: AgentCapabilities = {
  headlessJson: true,
  streamingJson: true,
  supportsTurnLimit: false,
  supportsReadOnlyPlan: true,
  supportsSandboxFlag: true,
  supportsToolAllowlist: false,
  supportsExtensionAllowlist: false,
  internalModelRequestsEnforceable: false,
}

async function resolveAgyExecutable(): Promise<string | undefined> {
  const cmd = process.platform === 'win32' ? 'where.exe' : 'which'
  try {
    const { stdout } = await execFileAsync(cmd, ['agy'], { timeout: 5_000 })
    const first = stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean)
    return first
  } catch {
    return undefined
  }
}

export class AgyCliAdapter implements CodingAgentAdapter {
  readonly id = 'agy'
  readonly displayName = 'Antigravity CLI (agy)'

  async discover(_options?: AgentDiscoverOptions): Promise<AgentDiscoveryInfo> {
    const executablePath = await resolveAgyExecutable()
    if (!executablePath) {
      return {
        id: this.id,
        displayName: this.displayName,
        installed: false,
        minSupportedVersion: AGY_CLI_MIN_VERSION,
        versionSupported: false,
        authReady: false,
        authMethod: 'none',
        authSummary: 'agy executable not found on PATH.',
        freeTierSafeguardPassed: true,
        billingSafeguardNote: 'agy uses Antigravity account session.',
        capabilities: AGY_CLI_CAPABILITIES,
        issues: ['agy executable not found on PATH.'],
      }
    }

    let version: string | undefined
    try {
      const { stdout } = await execFileAsync(executablePath, ['--version'], { timeout: 5_000 })
      version = stdout.trim()
    } catch {
      // ignore
    }

    const versionSupported = version ? isVersionAtLeast(version, AGY_CLI_MIN_VERSION) : false
    let authReady = false
    let authSummary = 'agy models check failed.'
    const issues: string[] = []

    try {
      const { stdout } = await execFileAsync(executablePath, ['models'], { timeout: 15_000 })
      if (stdout.includes('gemini-') || stdout.trim().length > 0) {
        authReady = true
        authSummary = 'Authenticated via Antigravity CLI session.'
      }
    } catch (err) {
      issues.push(err instanceof Error ? err.message : String(err))
    }

    if (!versionSupported) {
      issues.push(`agy version ${version ?? 'unknown'} is below minimum ${AGY_CLI_MIN_VERSION}.`)
    }

    return {
      id: this.id,
      displayName: this.displayName,
      installed: true,
      executablePath,
      ...(version !== undefined ? { version } : {}),
      minSupportedVersion: AGY_CLI_MIN_VERSION,
      versionSupported,
      authReady,
      authMethod: authReady ? 'google-oauth-individual' : 'none',
      authSummary,
      freeTierSafeguardPassed: true,
      billingSafeguardNote: 'agy uses Antigravity CLI session with --sandbox.',
      capabilities: AGY_CLI_CAPABILITIES,
      issues,
    }
  }

  async execute(request: AgentExecutionRequest): Promise<AgentExecutionResult> {
    const startMs = Date.now()
    const executablePath = await resolveAgyExecutable()
    if (!executablePath) {
      return {
        agentId: this.id,
        status: 'failed',
        summaryText: 'agy executable not found on PATH.',
        toolEvents: [],
        changedFiles: [],
        durationMs: Date.now() - startMs,
        exitCode: null,
        reportedModels: [],
        usage: { modelIds: [], pricingStatus: 'not_reported' },
        error: {
          code: 'agent_not_installed',
          message: 'agy executable not found on PATH.',
          retryable: false,
        },
      }
    }

    const mode =
      request.readOnly || request.approvalMode === 'plan'
        ? 'plan'
        : 'accept-edits'

    const model = request.model ?? 'gemini-4-hydrogen-medium'
    const args: string[] = [
      '--output-format',
      'json',
      `--mode=${mode}`,
      '--sandbox',
      '--disable-slash-commands',
      '--model',
      model,
    ]
    const sessionSettings =
      request.readOnly || request.approvalMode === 'plan'
        ? {
            toolPermission: 'request-review',
            permissions: {
              allow: ['read_file', 'list_dir', 'grep_search', 'find_by_name'],
            },
          }
        : {
            toolPermission: 'request-review',
            permissions: {
              allow: [
                'read_file',
                'list_dir',
                'grep_search',
                'find_by_name',
                'write_file',
                'edit_file',
              ],
            },
          }
    args.push('--settings', JSON.stringify(sessionSettings))
    if (request.timeoutMs !== undefined && request.timeoutMs > 0) {
      args.push('--print-timeout', `${Math.ceil(request.timeoutMs / 1000)}s`)
    }
    if (request.jsonSchema) {
      args.push('--json-schema', request.jsonSchema)
    }
    args.push(`-p=${request.prompt}`)

    const env = buildScopedAgentEnv(request)

    return await new Promise<AgentExecutionResult>((resolvePromise) => {
      const child = spawn(executablePath, args, {
        cwd: request.workingDir,
        env,
        shell: false,
      })

      let stdout = ''
      let stderr = ''
      let settled = false

      const finish = (res: AgentExecutionResult): void => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        resolvePromise(res)
      }

      const timer =
        request.timeoutMs !== undefined && request.timeoutMs > 0
          ? setTimeout(() => {
              if (child.pid) void killProcessTree(child.pid)
              finish({
                agentId: this.id,
                status: 'timeout',
                summaryText: `agy timed out after ${request.timeoutMs}ms`,
                toolEvents: [],
                changedFiles: [],
                durationMs: Date.now() - startMs,
                exitCode: null,
                reportedModels: [model],
                usage: { modelIds: [model], pricingStatus: 'not_reported' },
                error: {
                  code: 'timeout',
                  message: `agy timed out after ${request.timeoutMs}ms`,
                  retryable: true,
                },
              })
            }, request.timeoutMs)
          : undefined

      if (request.signal) {
        request.signal.addEventListener(
          'abort',
          () => {
            if (child.pid) void killProcessTree(child.pid)
            finish({
              agentId: this.id,
              status: 'cancelled',
              summaryText: 'agy execution aborted by signal',
              toolEvents: [],
              changedFiles: [],
              durationMs: Date.now() - startMs,
              exitCode: null,
              reportedModels: [model],
              usage: { modelIds: [model], pricingStatus: 'not_reported' },
              error: {
                code: 'cancelled',
                message: 'agy execution aborted by signal',
                retryable: false,
              },
            })
          },
          { once: true },
        )
      }

      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8')
      })
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8')
      })

      child.on('close', (code) => {
        const durationMs = Date.now() - startMs

        let parsed:
          | {
              conversation_id?: string
              status?: string
              response?: string
              structured_output?: unknown
              num_turns?: number
              usage?: {
                input_tokens?: number
                output_tokens?: number
                thinking_tokens?: number
                cache_read_tokens?: number
                total_tokens?: number
              }
            }
          | undefined

        const lines = stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l.startsWith('{'))
        for (let i = lines.length - 1; i >= 0; i--) {
          try {
            parsed = JSON.parse(lines[i]!) as typeof parsed
            break
          } catch {
            // continue
          }
        }

        const ok = code === 0 && parsed?.status === 'SUCCESS'
        const usage: AgentUsageTelemetry = {
          ...(parsed?.usage?.input_tokens !== undefined
            ? { promptTokens: parsed.usage.input_tokens }
            : {}),
          ...(parsed?.usage?.output_tokens !== undefined
            ? { completionTokens: parsed.usage.output_tokens }
            : {}),
          ...(parsed?.usage?.thinking_tokens !== undefined
            ? { thinkingTokens: parsed.usage.thinking_tokens }
            : {}),
          ...(parsed?.usage?.cache_read_tokens !== undefined
            ? { cachedTokens: parsed.usage.cache_read_tokens }
            : {}),
          ...(parsed?.usage?.total_tokens !== undefined
            ? { totalTokens: parsed.usage.total_tokens }
            : {}),
          modelIds: [model],
          pricingStatus: 'not_reported',
        }

        const summaryText =
          parsed?.structured_output !== undefined
            ? JSON.stringify(parsed.structured_output)
            : parsed?.response?.trim() || stderr.trim() || `agy exited with code ${code}`
        finish({
          agentId: this.id,
          ...(parsed?.conversation_id !== undefined ? { sessionId: parsed.conversation_id } : {}),
          status: ok ? 'succeeded' : 'failed',
          summaryText,
          toolEvents: [],
          changedFiles: [],
          durationMs,
          exitCode: code,
          reportedModels: [model],
          usage,
          ...(ok
            ? {}
            : {
                error: {
                  code: 'execution_failed',
                  message: summaryText,
                  retryable: false,
                },
              }),
        })
      })
    })
  }
}
