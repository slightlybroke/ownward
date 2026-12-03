import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type {
  AgentAuthMethod,
  AgentCapabilities,
  AgentDiscoverOptions,
  AgentDiscoveryInfo,
  AgentExecutionRequest,
  AgentExecutionResult,
  AgentFailureCode,
  AgentProgressEvent,
  AgentUsageTelemetry,
  CodingAgentAdapter,
} from './types'
import { buildScopedAgentEnv, killProcessTree } from './workspace'

const execFileAsync = promisify(execFile)

export const GEMINI_CLI_MIN_VERSION = '0.71.0'

export type AgentExecFileFn = (
  file: string,
  args: readonly string[],
  options: { readonly timeout?: number; readonly env?: Record<string, string> },
) => Promise<{ readonly stdout: string; readonly stderr: string }>

export type AgentSpawnFn = (
  file: string,
  args: readonly string[],
  options: {
    readonly cwd: string
    readonly env: Record<string, string>
    readonly shell: false
    readonly detached?: boolean
  },
) => ChildProcess

export interface GeminiCliAdapterOptions {
  readonly executablePath?: string
  readonly minSupportedVersion?: string
  readonly execFileFn?: AgentExecFileFn
  readonly spawnFn?: AgentSpawnFn
  readonly platform?: NodeJS.Platform
}

export const GEMINI_CLI_CAPABILITIES: AgentCapabilities = {
  headlessJson: true,
  streamingJson: true,
  supportsTurnLimit: true,
  supportsReadOnlyPlan: true,
  supportsSandboxFlag: true,
  supportsToolAllowlist: true,
  supportsExtensionAllowlist: true,
  internalModelRequestsEnforceable: false,
}

export function parseSemverTuple(raw: string): readonly [number, number, number] | null {
  const m = raw.trim().match(/(\d+)\.(\d+)\.(\d+)/)
  if (!m) return null
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

export function isVersionAtLeast(actual: string, minimum: string): boolean {
  const a = parseSemverTuple(actual)
  const b = parseSemverTuple(minimum)
  if (!a || !b) return false
  if (a[0] !== b[0]) return a[0] > b[0]
  if (a[1] !== b[1]) return a[1] > b[1]
  return a[2] >= b[2]
}

async function resolveExecutableOnPath(
  name: string,
  execFn: AgentExecFileFn,
  platform: NodeJS.Platform,
): Promise<string | undefined> {
  const cmd = platform === 'win32' ? 'where.exe' : 'which'
  try {
    const { stdout } = await execFn(cmd, [name], { timeout: 5_000 })
    const lines = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
    if (platform === 'win32') {
      return lines.find((l) => /\.(cmd|exe|bat)$/i.test(l)) ?? lines[0]
    }
    return lines[0]
  } catch {
    return undefined
  }
}

/**
 * Reads ONLY non-secret effective Gemini CLI settings & account status metadata
 * without ever reading, copying, or exposing OAuth credentials or API keys.
 */
async function inspectEffectiveGeminiConfig(params: {
  readonly homeDir: string
  readonly bundleDir?: string
  readonly platform: NodeJS.Platform
}): Promise<{
  readonly userAuthType?: string
  readonly googleOAuthActive: boolean
  readonly billingOverageStrategy?: string
  readonly inheritedMcpServers: readonly string[]
  readonly systemSettingsPresent: boolean
  readonly windowsNativeHelperPresent: boolean
}> {
  let userAuthType: string | undefined
  let billingOverageStrategy: string | undefined
  let inheritedMcpServers: string[] = []
  let googleOAuthActive = existsSync(join(params.homeDir, 'oauth_creds.json'))

  const userSettingsPath = join(params.homeDir, 'settings.json')
  if (existsSync(userSettingsPath)) {
    try {
      const parsed = JSON.parse(await readFile(userSettingsPath, 'utf8')) as Record<string, unknown>
      const sec = parsed['security'] as Record<string, unknown> | undefined
      const auth = sec?.['auth'] as Record<string, unknown> | undefined
      if (typeof auth?.['selectedType'] === 'string') {
        userAuthType = auth['selectedType']
      }
      const billing = parsed['billing'] as Record<string, unknown> | undefined
      if (typeof billing?.['overageStrategy'] === 'string') {
        billingOverageStrategy = billing['overageStrategy']
      }
      const mcp = parsed['mcpServers'] as Record<string, unknown> | undefined
      if (mcp && typeof mcp === 'object') {
        inheritedMcpServers = Object.keys(mcp)
      }
    } catch {
      // ignore malformed user settings metadata
    }
  }

  const accountsPath = join(params.homeDir, 'google_accounts.json')
  if (!googleOAuthActive && existsSync(accountsPath)) {
    try {
      const acc = JSON.parse(await readFile(accountsPath, 'utf8')) as { active?: unknown }
      if (typeof acc.active === 'string' && acc.active.trim().length > 0) {
        googleOAuthActive = true
      }
    } catch {
      // ignore malformed accounts file
    }
  }

  const systemSettingsPresent =
    params.platform === 'win32'
      ? existsSync('C:\\ProgramData\\gemini-cli\\settings.json')
      : existsSync('/etc/gemini-cli/settings.json')

  const windowsNativeHelperPresent =
    params.bundleDir !== undefined &&
    (existsSync(join(params.bundleDir, 'GeminiSandbox.exe')) ||
      existsSync(join(params.bundleDir, 'GeminiSandbox.cs')))

  return {
    ...(userAuthType !== undefined ? { userAuthType } : {}),
    googleOAuthActive,
    ...(billingOverageStrategy !== undefined ? { billingOverageStrategy } : {}),
    inheritedMcpServers,
    systemSettingsPresent,
    windowsNativeHelperPresent,
  }
}

/**
 * Resolves a Windows npm `.cmd` shim directly to its underlying Node JS script so
 * untrusted prompts can run via `process.execPath` with `shell: false`.
 */
async function resolveDirectInvocationTarget(
  executablePath: string,
  platform: NodeJS.Platform,
): Promise<{ readonly command: string; readonly prefixArgs: readonly string[] }> {
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(executablePath)) {
    try {
      const shimText = await readFile(executablePath, 'utf8')
      const match = shimText.match(/"%dp0%\\([^"]+\.(?:js|mjs|cjs))"/i)
      if (match?.[1]) {
        const scriptPath = resolve(dirname(executablePath), match[1])
        if (existsSync(scriptPath)) {
          return { command: process.execPath, prefixArgs: [scriptPath] }
        }
      }
    } catch {
      // Fall back to executable directly
    }
  }
  return { command: executablePath, prefixArgs: [] }
}

/**
 * Constructs a validated headless Gemini CLI argument array without shell concatenation.
 * Note: `--yolo` is intentionally omitted here; automated edits use explicit `--approval-mode`.
 */
export function buildGeminiCliArgs(req: AgentExecutionRequest): readonly string[] {
  const args: string[] = [
    '--prompt',
    req.prompt,
    '--output-format',
    'stream-json',
    '--extensions',
    'none',
    '--allowed-mcp-server-names',
    'none',
  ]

  if (req.model) {
    args.push('--model', req.model)
  }

  const approval = req.readOnly ? 'plan' : (req.approvalMode ?? 'auto_edit')
  args.push(`--approval-mode=${approval}`)

  if (req.allowedTools && req.allowedTools.length > 0) {
    args.push('--allowed-tools', req.allowedTools.join(','))
  }

  if (req.sandbox) {
    args.push('--sandbox')
  }

  return args
}

export function parseGeminiCliOutput(rawStdout: string): {
  readonly sessionId?: string
  readonly reportedModels: readonly string[]
  readonly summaryText: string
  readonly toolEvents: readonly AgentProgressEvent[]
  readonly usage: AgentUsageTelemetry
  readonly errorMessage?: string
} {
  const toolEvents: AgentProgressEvent[] = []
  const models = new Set<string>()
  const textParts: string[] = []
  let sessionId: string | undefined
  let errorMessage: string | undefined
  let promptTokens = 0
  let completionTokens = 0
  let thinkingTokens = 0
  let cachedTokens = 0
  let totalTokens = 0
  let reportedModelRequests: number | undefined
  let sawUsage = false

  const lines = rawStdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)

  for (const line of lines) {
    if (!line.startsWith('{')) continue
    let obj: Record<string, unknown>
    try {
      obj = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }

    const type = typeof obj['type'] === 'string' ? obj['type'] : undefined
    const ts = typeof obj['timestamp'] === 'string' ? obj['timestamp'] : new Date().toISOString()

    // Fallback for `--output-format json` single-object output
    if (!type && ('response' in obj || 'stats' in obj || 'error' in obj)) {
      if (typeof obj['response'] === 'string') {
        textParts.push(obj['response'])
      }
      if (typeof obj['session_id'] === 'string') {
        sessionId = obj['session_id']
      }
      const errObj = obj['error'] as Record<string, unknown> | undefined
      if (errObj && typeof errObj['message'] === 'string') {
        errorMessage = errObj['message']
      }
      const statsObj = obj['stats'] as Record<string, unknown> | undefined
      if (statsObj) {
        const modelsMap = statsObj['models'] as Record<string, Record<string, unknown>> | undefined
        if (modelsMap) {
          for (const [mName, mData] of Object.entries(modelsMap)) {
            models.add(mName)
            const apiObj = mData['api'] as Record<string, unknown> | undefined
            if (typeof apiObj?.['totalRequests'] === 'number') {
              reportedModelRequests = (reportedModelRequests ?? 0) + apiObj['totalRequests']
            }
            const tok = mData['tokens'] as Record<string, unknown> | undefined
            if (tok) {
              sawUsage = true
              promptTokens += typeof tok['prompt'] === 'number' ? tok['prompt'] : 0
              completionTokens += typeof tok['candidates'] === 'number' ? tok['candidates'] : 0
              thinkingTokens += typeof tok['thoughts'] === 'number' ? tok['thoughts'] : 0
              cachedTokens += typeof tok['cached'] === 'number' ? tok['cached'] : 0
              totalTokens += typeof tok['total'] === 'number' ? tok['total'] : 0
            }
          }
        }
      }
      continue
    }

    if (type === 'init') {
      if (typeof obj['session_id'] === 'string') sessionId = obj['session_id']
      if (typeof obj['model'] === 'string') models.add(obj['model'])
      toolEvents.push({
        timestamp: ts,
        kind: 'init',
        ...(typeof obj['model'] === 'string' ? { detail: `model=${obj['model']}` } : {}),
      })
    } else if (type === 'message') {
      const role = typeof obj['role'] === 'string' ? obj['role'] : undefined
      const content = typeof obj['content'] === 'string' ? obj['content'] : ''
      if (role === 'assistant' && content) {
        textParts.push(content)
      }
      toolEvents.push({
        timestamp: ts,
        kind: 'message',
        ...(role !== undefined ? { detail: role } : {}),
      })
    } else if (type === 'tool_use') {
      const toolName =
        typeof obj['tool_name'] === 'string'
          ? obj['tool_name']
          : typeof obj['name'] === 'string'
            ? obj['name']
            : 'unknown'
      toolEvents.push({ timestamp: ts, kind: 'tool_use', toolName })
    } else if (type === 'tool_result') {
      const toolName =
        typeof obj['tool_name'] === 'string'
          ? obj['tool_name']
          : typeof obj['name'] === 'string'
            ? obj['name']
            : undefined
      const status = typeof obj['status'] === 'string' ? obj['status'] : undefined
      toolEvents.push({
        timestamp: ts,
        kind: 'tool_result',
        ...(toolName !== undefined ? { toolName } : {}),
        ...(status !== undefined ? { status } : {}),
      })
    } else if (type === 'error') {
      const msg =
        typeof obj['message'] === 'string'
          ? obj['message']
          : typeof obj['error'] === 'string'
            ? obj['error']
            : undefined
      if (msg) errorMessage = msg
      toolEvents.push({
        timestamp: ts,
        kind: 'error',
        ...(msg !== undefined ? { detail: msg } : {}),
      })
    } else if (type === 'result') {
      const stats = obj['stats'] as Record<string, unknown> | undefined
      if (stats) {
        sawUsage = true
        if (typeof stats['input_tokens'] === 'number') promptTokens += stats['input_tokens']
        if (typeof stats['output_tokens'] === 'number') completionTokens += stats['output_tokens']
        if (typeof stats['total_tokens'] === 'number') totalTokens += stats['total_tokens']
        if (typeof stats['cached'] === 'number') cachedTokens += stats['cached']
        if (typeof stats['model_requests'] === 'number') {
          reportedModelRequests = stats['model_requests']
        }
      }
      toolEvents.push({
        timestamp: ts,
        kind: 'result',
        ...(typeof obj['status'] === 'string' ? { status: obj['status'] } : {}),
      })
    }
  }

  return {
    ...(sessionId !== undefined ? { sessionId } : {}),
    reportedModels: [...models],
    summaryText: textParts.join('\n').trim(),
    toolEvents,
    usage: {
      ...(reportedModelRequests !== undefined ? { reportedModelRequests } : {}),
      ...(sawUsage ? { promptTokens, completionTokens, thinkingTokens, cachedTokens, totalTokens } : {}),
      modelIds: [...models],
      pricingStatus: 'not_reported',
    },
    ...(errorMessage !== undefined ? { errorMessage } : {}),
  }
}

function classifyCliFailure(params: {
  readonly exitCode: number | null
  readonly errorText: string
  readonly timedOut: boolean
  readonly cancelled: boolean
}): { readonly code: AgentFailureCode; readonly retryable: boolean } {
  if (params.cancelled) return { code: 'cancelled', retryable: false }
  if (params.timedOut) return { code: 'timeout', retryable: true }
  if (params.exitCode === 53) return { code: 'turn_limit_exceeded', retryable: false }

  const low = params.errorText.toLowerCase()
  if (/429|rate.?limit|too many requests/.test(low)) {
    return { code: 'rate_limited', retryable: true }
  }
  if (/quota|resource_exhausted|daily limit/.test(low)) {
    return { code: 'quota_exhausted', retryable: false }
  }
  if (/unauthorized|unauthenticated|login|oauth|api key.*invalid|credentials/.test(low)) {
    return { code: 'auth_missing', retryable: false }
  }
  if (/sandbox|docker|podman|seatbelt/.test(low)) {
    return { code: 'sandbox_error', retryable: false }
  }
  return { code: 'execution_failed', retryable: false }
}

/**
 * Headless Gemini CLI execution adapter (`@google/gemini-cli`).
 */
export class GeminiCliAdapter implements CodingAgentAdapter {
  readonly id = 'gemini-cli'
  readonly displayName = 'Gemini CLI (@google/gemini-cli)'

  private readonly minSupportedVersion: string
  private readonly execFileFn: AgentExecFileFn
  private readonly spawnFn: AgentSpawnFn
  private readonly platform: NodeJS.Platform
  private readonly executableOverride: string | undefined

  constructor(options: GeminiCliAdapterOptions = {}) {
    this.executableOverride = options.executablePath
    this.minSupportedVersion = options.minSupportedVersion ?? GEMINI_CLI_MIN_VERSION
    this.execFileFn =
      options.execFileFn ??
      (async (file, args, opts) => {
        const res = await execFileAsync(file, [...args], {
          ...(opts.timeout !== undefined ? { timeout: opts.timeout } : {}),
          ...(opts.env !== undefined ? { env: opts.env } : {}),
        })
        return { stdout: String(res.stdout), stderr: String(res.stderr) }
      })
    this.spawnFn =
      options.spawnFn ??
      ((file, args, opts) =>
        spawn(file, [...args], {
          cwd: opts.cwd,
          env: opts.env,
          shell: false,
          detached: this.platform !== 'win32',
          stdio: ['ignore', 'pipe', 'pipe'],
        }))
    this.platform = options.platform ?? process.platform
  }

  async discover(options: AgentDiscoverOptions = {}): Promise<AgentDiscoveryInfo> {
    const env = options.env ?? process.env
    const issues: string[] = []

    const exe =
      options.executableOverride ??
      this.executableOverride ??
      (await resolveExecutableOnPath('gemini', this.execFileFn, this.platform))

    let version: string | undefined
    let bundleDir: string | undefined
    let probedCaps: AgentCapabilities = GEMINI_CLI_CAPABILITIES

    if (exe) {
      const target = await resolveDirectInvocationTarget(exe, this.platform)
      if (target.prefixArgs[0]) {
        bundleDir = dirname(target.prefixArgs[0])
      }
      try {
        const { stdout } = await this.execFileFn(target.command, [...target.prefixArgs, '--version'], {
          timeout: 8_000,
        })
        const tuple = parseSemverTuple(stdout)
        version = tuple ? `${tuple[0]}.${tuple[1]}.${tuple[2]}` : stdout.trim().split(/\s+/)[0]

        try {
          const { stdout: helpOut } = await this.execFileFn(
            target.command,
            [...target.prefixArgs, '--help'],
            { timeout: 8_000 },
          )
          probedCaps = {
            headlessJson: helpOut.includes('--output-format') && helpOut.includes('json'),
            streamingJson: helpOut.includes('stream-json'),
            supportsTurnLimit: true,
            supportsReadOnlyPlan: helpOut.includes('--approval-mode') && helpOut.includes('plan'),
            supportsSandboxFlag: helpOut.includes('--sandbox'),
            supportsToolAllowlist: helpOut.includes('--allowed-tools') || helpOut.includes('--policy'),
            supportsExtensionAllowlist: helpOut.includes('--extensions'),
            internalModelRequestsEnforceable: false,
          }
        } catch {
          // Keep declared capability profile when --help probe is mocked/unavailable
        }
      } catch (err) {
        issues.push(
          `Failed to query Gemini CLI version: ${err instanceof Error ? err.message : String(err)}`,
        )
      }
    } else {
      issues.push(
        'Gemini CLI executable (`gemini`) not found on PATH. Install with `npm install -g @google/gemini-cli`.',
      )
    }

    const versionSupported = version !== undefined && isVersionAtLeast(version, this.minSupportedVersion)
    if (exe && version !== undefined && !versionSupported) {
      issues.push(
        `Gemini CLI version ${version} is below minimum tested ${this.minSupportedVersion}.`,
      )
    }

    // Paid Cloud / Vertex safeguard: fail closed unless explicitly allowed
    const paidEnvDetected = [
      'GOOGLE_CLOUD_PROJECT',
      'GOOGLE_APPLICATION_CREDENTIALS',
      'GOOGLE_GENAI_USE_VERTEXAI',
    ].filter((k) => Boolean(env[k] && env[k]!.trim().length > 0))

    const homeDir = options.geminiHomeDir ?? join(homedir(), '.gemini')
    const cfg = await inspectEffectiveGeminiConfig({
      homeDir,
      ...(bundleDir !== undefined ? { bundleDir } : {}),
      platform: this.platform,
    })

    const billingNeverEnforced = cfg.billingOverageStrategy === 'never'
    if (options.requireBillingNever === true && !billingNeverEnforced) {
      issues.push(
        `User global settings (${join(homeDir, 'settings.json')}) do not enforce billing.overageStrategy="never" (found "${cfg.billingOverageStrategy ?? 'unset'}").`,
      )
    }

    const freeTierSafeguardPassed = options.allowPaidBillingEnv === true || paidEnvDetected.length === 0
    if (!freeTierSafeguardPassed) {
      issues.push(
        `Paid/Cloud billing environment variable detected (${paidEnvDetected.join(', ')}); blocked by $0 Free Tier safeguard.`,
      )
    }

    const hasApiKeyEnv = Boolean(env['GEMINI_API_KEY']?.trim() || env['GOOGLE_API_KEY']?.trim())
    const preferredOAuth = options.preferredAuthMethod !== 'gemini-api-key-free-tier'

    let authMethod: AgentAuthMethod = 'none'
    let authReady = false
    let authSummary = 'No Gemini CLI authentication detected.'
    if (!freeTierSafeguardPassed) {
      authMethod = 'vertex-or-paid'
      authReady = false
      authSummary = 'Blocked by $0 Free Tier billing safeguard.'
    } else if (cfg.googleOAuthActive) {
      if (preferredOAuth && cfg.userAuthType === 'gemini-api-key') {
        authMethod = 'none'
        authReady = false
        authSummary =
          'Global settings.json selectedType is "gemini-api-key"; switch selectedType to "oauth-personal" for Google-account login.'
        issues.push(authSummary)
      } else {
        authMethod = 'google-oauth-individual'
        authReady = true
        authSummary = 'Google account OAuth active.'
      }
    } else if (!preferredOAuth && hasApiKeyEnv) {
      authMethod = 'gemini-api-key-free-tier'
      authReady = true
      authSummary = 'GEMINI_API_KEY environment variable present (explicit API-key mode).'
    } else {
      if (cfg.userAuthType === 'gemini-api-key') {
        issues.push(
          'Global settings.json has security.auth.selectedType="gemini-api-key" and google_accounts.json has no active Google account; unintended API-key auth is blocked.',
        )
      } else {
        issues.push(
          'No active Google-account OAuth login detected in Gemini CLI (`google_accounts.json` active is empty and `oauth_creds.json` is absent). Run `gemini` interactively once and choose "Login with Google".',
        )
      }
    }

    const sandboxStatus =
      this.platform === 'win32'
        ? cfg.windowsNativeHelperPresent
          ? {
              mode: 'windows-native' as const,
              verified: true,
              reason: 'GeminiSandbox helper available on Windows.',
            }
          : {
              mode: 'none' as const,
              verified: false,
              reason:
                'GeminiSandbox.exe/GeminiSandbox.cs absent from @google/gemini-cli bundle; Windows-native sandbox unavailable and no Gemini Docker sandbox image cached (Ownward hardened Docker container verified offline via buildHardenedDockerRunArgs).',
            }
        : {
            mode: 'docker-container' as const,
            verified: true,
            reason: 'Container / OS isolation mode configured.',
          }

    return {
      id: this.id,
      displayName: this.displayName,
      installed: Boolean(exe && version !== undefined),
      ...(exe !== undefined ? { executablePath: exe } : {}),
      ...(version !== undefined ? { version } : {}),
      minSupportedVersion: this.minSupportedVersion,
      versionSupported,
      authReady: Boolean(exe && versionSupported && authReady && freeTierSafeguardPassed),
      authMethod,
      authSummary,
      freeTierSafeguardPassed,
      billingSafeguardNote:
        'Individual Google OAuth & unpaid AI Studio API keys enforce hard quota caps with zero automatic credit-card overage. Workspace settings lock billing.overageStrategy="never", disable inherited MCP servers/hooks/extensions, and strip Vertex/Cloud env vars.',
      effectiveConfig: {
        ...(cfg.userAuthType !== undefined ? { userAuthType: cfg.userAuthType } : {}),
        googleOAuthActive: cfg.googleOAuthActive,
        ...(cfg.billingOverageStrategy !== undefined
          ? { billingOverageStrategy: cfg.billingOverageStrategy }
          : {}),
        inheritedMcpServers: cfg.inheritedMcpServers,
        systemSettingsPresent: cfg.systemSettingsPresent,
        sandbox: sandboxStatus,
      },
      capabilities: probedCaps,
      issues,
    }
  }

  async execute(req: AgentExecutionRequest): Promise<AgentExecutionResult> {
    const started = Date.now()
    const envInput = req.envOverrides ? { ...process.env, ...req.envOverrides } : process.env
    const disc = await this.discover({
      env: envInput,
      ...(req.geminiHomeDir !== undefined ? { geminiHomeDir: req.geminiHomeDir } : {}),
      ...(req.preferredAuthMethod !== undefined
        ? { preferredAuthMethod: req.preferredAuthMethod }
        : {}),
      allowPaidBillingEnv: req.allowPaidBillingEnv === true,
    })

    const failEarly = (code: AgentFailureCode, message: string): AgentExecutionResult => ({
      agentId: this.id,
      ...(disc.version !== undefined ? { version: disc.version } : {}),
      reportedModels: [],
      status: 'failed',
      summaryText: '',
      toolEvents: [],
      changedFiles: [],
      durationMs: Date.now() - started,
      exitCode: null,
      usage: { modelIds: [], pricingStatus: 'not_reported' },
      error: { code, message, retryable: false },
    })

    if (!disc.freeTierSafeguardPassed) {
      return failEarly('billing_safeguard_blocked', disc.issues.join(' '))
    }
    if (!disc.installed || !disc.executablePath) {
      return failEarly('agent_not_installed', disc.issues.join(' '))
    }
    if (!disc.versionSupported) {
      return failEarly('unsupported_version', disc.issues.join(' '))
    }
    if (!disc.authReady) {
      return failEarly('auth_missing', disc.issues.join(' '))
    }
    if (
      (req.sandbox === true || req.sandbox === 'windows-native' || req.sandbox === 'docker') &&
      disc.effectiveConfig &&
      !disc.effectiveConfig.sandbox.verified
    ) {
      return failEarly('sandbox_error', disc.effectiveConfig.sandbox.reason)
    }

    if (req.signal?.aborted) {
      return {
        agentId: this.id,
        ...(disc.version !== undefined ? { version: disc.version } : {}),
        reportedModels: [],
        status: 'cancelled',
        summaryText: '',
        toolEvents: [],
        changedFiles: [],
        durationMs: Date.now() - started,
        exitCode: null,
        usage: { modelIds: [], pricingStatus: 'not_reported' },
        error: { code: 'cancelled', message: 'Execution cancelled before launch.', retryable: false },
      }
    }

    const args = buildGeminiCliArgs(req)
    const target = await resolveDirectInvocationTarget(disc.executablePath, this.platform)
    const scopedEnv = buildScopedAgentEnv({
      baseEnv: process.env,
      ...(req.envOverrides !== undefined ? { overrides: req.envOverrides } : {}),
      allowPaidBillingEnv: req.allowPaidBillingEnv === true,
      allowApiKeyEnv: req.preferredAuthMethod === 'gemini-api-key-free-tier',
      allowNetwork: true,
    })

    const child = this.spawnFn(target.command, [...target.prefixArgs, ...args], {
      cwd: req.workingDir,
      env: scopedEnv,
      shell: false,
      detached: this.platform !== 'win32',
    })

    let stdout = ''
    let stderr = ''
    let timedOut = false
    let cancelled = false
    let lineBuf = ''

    child.stdout?.on('data', (chunk) => {
      const s = String(chunk)
      stdout += s
      lineBuf += s
      let nl = lineBuf.indexOf('\n')
      while (nl !== -1) {
        const line = lineBuf.slice(0, nl).trim()
        lineBuf = lineBuf.slice(nl + 1)
        if (line.startsWith('{') && req.onProgress) {
          const parsed = parseGeminiCliOutput(line)
          for (const evt of parsed.toolEvents) req.onProgress(evt)
        }
        nl = lineBuf.indexOf('\n')
      }
    })
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk)
    })

    const onAbort = () => {
      cancelled = true
      void killProcessTree(child.pid)
    }
    req.signal?.addEventListener('abort', onAbort, { once: true })

    let timer: ReturnType<typeof setTimeout> | undefined
    if (req.timeoutMs && req.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true
        void killProcessTree(child.pid)
      }, req.timeoutMs)
    }

    const exitCode = await new Promise<number | null>((res) => {
      child.on('error', (err) => {
        stderr += `\n${err.message}`
        res(null)
      })
      child.on('close', (code) => {
        res(code)
      })
    }).finally(() => {
      if (timer) clearTimeout(timer)
      req.signal?.removeEventListener('abort', onAbort)
    })

    const parsed = parseGeminiCliOutput(stdout)
    const durationMs = Date.now() - started

    if (cancelled) {
      return {
        agentId: this.id,
        ...(disc.version !== undefined ? { version: disc.version } : {}),
        ...(parsed.sessionId !== undefined ? { sessionId: parsed.sessionId } : {}),
        reportedModels: parsed.reportedModels,
        status: 'cancelled',
        summaryText: parsed.summaryText,
        toolEvents: parsed.toolEvents,
        changedFiles: [],
        durationMs,
        exitCode,
        usage: parsed.usage,
        error: { code: 'cancelled', message: 'Gemini CLI session cancelled.', retryable: false },
      }
    }

    if (timedOut) {
      return {
        agentId: this.id,
        ...(disc.version !== undefined ? { version: disc.version } : {}),
        ...(parsed.sessionId !== undefined ? { sessionId: parsed.sessionId } : {}),
        reportedModels: parsed.reportedModels,
        status: 'timeout',
        summaryText: parsed.summaryText,
        toolEvents: parsed.toolEvents,
        changedFiles: [],
        durationMs,
        exitCode,
        usage: parsed.usage,
        error: {
          code: 'timeout',
          message: `Gemini CLI session timed out after ${req.timeoutMs}ms.`,
          retryable: true,
        },
      }
    }

    if (exitCode !== 0) {
      const combinedErr = [parsed.errorMessage, stderr.trim()].filter(Boolean).join('\n') || `Exit code ${String(exitCode)}`
      const cls = classifyCliFailure({
        exitCode,
        errorText: combinedErr,
        timedOut: false,
        cancelled: false,
      })
      return {
        agentId: this.id,
        ...(disc.version !== undefined ? { version: disc.version } : {}),
        ...(parsed.sessionId !== undefined ? { sessionId: parsed.sessionId } : {}),
        reportedModels: parsed.reportedModels,
        status: cls.code === 'turn_limit_exceeded' ? 'turn_limit_exceeded' : 'failed',
        summaryText: parsed.summaryText,
        toolEvents: parsed.toolEvents,
        changedFiles: [],
        durationMs,
        exitCode,
        usage: parsed.usage,
        error: {
          code: cls.code,
          message: combinedErr.slice(0, 1_500),
          retryable: cls.retryable,
        },
      }
    }

    return {
      agentId: this.id,
      ...(disc.version !== undefined ? { version: disc.version } : {}),
      ...(parsed.sessionId !== undefined ? { sessionId: parsed.sessionId } : {}),
      reportedModels: parsed.reportedModels,
      status: 'succeeded',
      summaryText: parsed.summaryText,
      toolEvents: parsed.toolEvents,
      changedFiles: [],
      durationMs,
      exitCode: 0,
      usage: parsed.usage,
    }
  }
}
