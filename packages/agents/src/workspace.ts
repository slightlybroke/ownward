import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, normalize, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { AgentWorkspaceIsolationSpec, AgentWorkspaceScope } from './types'

const execFileAsync = promisify(execFile)

export interface IsolatedAgentWorkspace {
  readonly workspaceDir: string
  readonly baseCommit: string
  readonly baselineRepoPath: string
  readonly usingGitWorktree: boolean
  readonly spec: AgentWorkspaceIsolationSpec
  readonly agentSettingsPath: string
  readonly agentSettingsHash: string
  cleanup(): Promise<void>
}

export interface CapturedWorkspaceChanges {
  readonly valid: boolean
  readonly changedFiles: readonly string[]
  readonly createdFiles: readonly string[]
  readonly modifiedFiles: readonly string[]
  readonly deletedFiles: readonly string[]
  readonly patch: string
  readonly violations: readonly string[]
}

const PAID_CLOUD_ENV_VARS = [
  'GOOGLE_CLOUD_PROJECT',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'GOOGLE_GENAI_USE_VERTEXAI',
  'VERTEX_PROJECT',
] as const

const BLOCKED_SECRET_ENV_PREFIXES = [
  'OWNWARD_',
  'OPENAI_',
  'ANTHROPIC_',
  'AWS_',
  'AZURE_',
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'NPM_TOKEN',
] as const

const SAFE_SYSTEM_ENV_KEYS = [
  'PATH',
  'Path',
  'PATHEXT',
  'SystemRoot',
  'WINDIR',
  'COMSPEC',
  'TEMP',
  'TMP',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'TERM',
  'NODE_EXTRA_CA_CERTS',
] as const

/**
 * Constructs a strictly scoped environment map for coding-agent child processes,
 * stripping Ownward secrets, unrelated provider keys, and implicit Vertex/Cloud billing variables.
 */
export function buildScopedAgentEnv(params: {
  readonly baseEnv?: Readonly<Record<string, string | undefined>>
  readonly overrides?: Readonly<Record<string, string | undefined>>
  readonly allowPaidBillingEnv?: boolean
  readonly allowApiKeyEnv?: boolean
  readonly allowNetwork?: boolean
  readonly geminiUserHome?: string
}): Record<string, string> {
  const src = params.baseEnv ?? process.env
  const out: Record<string, string> = {}

  for (const key of SAFE_SYSTEM_ENV_KEYS) {
    const val = src[key]
    if (val !== undefined) {
      out[key] = val
    }
  }

  // Forward HOME/USERPROFILE only when explicitly provided or isolated for OAuth
  if (params.geminiUserHome !== undefined) {
    out['HOME'] = params.geminiUserHome
    out['USERPROFILE'] = params.geminiUserHome
    out['GEMINI_CLI_HOME'] = params.geminiUserHome
  }

  // Never allow telemetry uploads or auto-updates during deterministic headless tasks
  out['GEMINI_TELEMETRY_ENABLED'] = 'false'

  if (params.allowNetwork === false) {
    // Explicit fail-closed proxy values to block accidental outbound calls inside no-network tests
    out['HTTP_PROXY'] = 'http://127.0.0.1:0'
    out['HTTPS_PROXY'] = 'http://127.0.0.1:0'
    out['NO_PROXY'] = ''
  }

  if (params.overrides) {
    for (const [k, v] of Object.entries(params.overrides)) {
      if (v === undefined) continue
      if (BLOCKED_SECRET_ENV_PREFIXES.some((p) => k.toUpperCase().startsWith(p))) {
        continue
      }
      if (!params.allowPaidBillingEnv && (PAID_CLOUD_ENV_VARS as readonly string[]).includes(k)) {
        continue
      }
      if (!params.allowApiKeyEnv && (k === 'GEMINI_API_KEY' || k === 'GOOGLE_API_KEY')) {
        continue
      }
      out[k] = v
    }
  }

  return out
}

/**
 * Constructs hardened `docker run` argument array mounting ONLY the isolated disposable
 * workspace (`rw`) and optional Gemini CLI bundle (`ro`), without Docker socket,
 * Ownward secrets, campaign ledgers, or unrelated host paths.
 */
export function buildHardenedDockerRunArgs(params: {
  readonly image: string
  readonly workspaceDir: string
  readonly command: readonly string[]
  readonly bundleDir?: string
  readonly networkMode?: 'none' | 'bridge'
}): readonly string[] {
  const args: string[] = [
    'run',
    '--rm',
    '--init',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--pids-limit=256',
    '--memory=2048m',
    '--user=node',
    '--workdir=/workspace',
    `--network=${params.networkMode ?? 'none'}`,
    '--mount',
    `type=bind,src=${resolve(params.workspaceDir)},dst=/workspace`,
  ]
  if (params.bundleDir) {
    args.push('--mount', `type=bind,src=${resolve(params.bundleDir)},dst=/opt/gemini-bundle,readonly`)
  }
  args.push('--env', 'HOME=/tmp', '--env', 'GEMINI_TELEMETRY_ENABLED=false', params.image, ...params.command)
  return args
}

function sha256Lf(text: string): string {
  return createHash('sha256').update(text.replace(/\r\n/g, '\n'), 'utf8').digest('hex')
}

export function normalizeRepoRelativePath(p: string): string {
  return normalize(p).replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '')
}

export function isSensitiveOrForbiddenRepoPath(relPath: string): boolean {
  const norm = normalizeRepoRelativePath(relPath)
  if (!norm || norm.startsWith('..') || norm.includes('/../')) return true
  if (
    /(^|\/)(\.env($|\.)|\.local\/|\.git\/|\.gemini\/|secrets?\/|credentials?\/|campaign-ledger\.json$|active\.lock$)/i.test(
      norm,
    )
  ) {
    return true
  }
  if (/\.(pem|key|p12|pfx|crt)$/i.test(norm)) return true
  if (/^(\.github\/|task\.toml$|instruction\.md$|Dockerfile$|solution\/|tests\/test\.sh$)/i.test(norm)) {
    return true
  }
  return false
}

export function isTestOrVerifierPath(relPath: string): boolean {
  const norm = normalizeRepoRelativePath(relPath)
  return /(\.test\.|\.spec\.|_test\.py$|\/tests\/|^tests\/|__tests__|vitest\.config)/i.test(norm)
}

function validatePathForRole(
  relPath: string,
  scope: AgentWorkspaceScope,
): string | null {
  const norm = normalizeRepoRelativePath(relPath)
  if (isSensitiveOrForbiddenRepoPath(norm)) {
    return `Path "${norm}" is forbidden or sensitive.`
  }

  if (scope.blockedPaths) {
    for (const blocked of scope.blockedPaths) {
      const nb = normalizeRepoRelativePath(blocked)
      if (norm === nb || norm.startsWith(`${nb}/`)) {
        return `Path "${norm}" is explicitly blocked (${nb}).`
      }
    }
  }

  if (scope.readOnly) {
    return `Path "${norm}" modified while workspace scope is read-only.`
  }

  if (scope.role === 'test_authoring') {
    if (!isTestOrVerifierPath(norm)) {
      return `test_authoring role cannot modify non-test path "${norm}".`
    }
  } else if (scope.role === 'reference_implementation') {
    if (isTestOrVerifierPath(norm)) {
      return `reference_implementation role cannot modify test or verifier path "${norm}".`
    }
  } else if (scope.role === 'diagnostic_readonly') {
    return `diagnostic_readonly role cannot modify "${norm}".`
  }

  if (scope.allowedWritePaths && scope.allowedWritePaths.length > 0) {
    const allowed = scope.allowedWritePaths.some((entry) => {
      const ne = normalizeRepoRelativePath(entry)
      return norm === ne || norm.startsWith(`${ne}/`)
    })
    if (!allowed) {
      return `Path "${norm}" is outside explicit allowedWritePaths.`
    }
  }

  return null
}

/**
 * Creates a disposable isolated workspace anchored at `spec.baseCommit`,
 * completely separate from the original repository and Ownward ledgers, and
 * writes a hardened workspace `.gemini/settings.json`.
 */
export async function createIsolatedAgentWorkspace(
  spec: AgentWorkspaceIsolationSpec,
): Promise<IsolatedAgentWorkspace> {
  const repoRoot = resolve(spec.baselineRepoPath)
  const workspaceDir = await mkdtemp(join(tmpdir(), `ownward-agent-${spec.scope.role}-`))
  let usingGitWorktree = false

  try {
    await execFileAsync(
      'git',
      ['-C', repoRoot, 'worktree', 'add', '--detach', workspaceDir, spec.baseCommit],
      { timeout: 30_000 },
    )
    usingGitWorktree = true
  } catch {
    // Fallback for test fixtures or shallow repos without git worktree metadata
    await execFileAsync('git', ['clone', '--no-hardlinks', repoRoot, workspaceDir], {
      timeout: 30_000,
    }).catch(async () => {
      const { cp } = await import('node:fs/promises')
      await cp(repoRoot, workspaceDir, {
        recursive: true,
        filter: (src) => !src.includes('.local') && !src.includes(`${join('.git')}`),
      })
      await execFileAsync('git', ['init', workspaceDir], { timeout: 10_000 })
      await execFileAsync('git', ['-C', workspaceDir, 'add', '.'], { timeout: 10_000 })
      await execFileAsync(
        'git',
        [
          '-C',
          workspaceDir,
          '-c',
          'user.name=Ownward',
          '-c',
          'user.email=builder@ownward.local',
          'commit',
          '--allow-empty',
          '-m',
          'baseline',
        ],
        { timeout: 10_000 },
      )
    })
    await execFileAsync('git', ['-C', workspaceDir, 'checkout', spec.baseCommit], {
      timeout: 20_000,
    }).catch(() => undefined)
  }

  // Pre-configure Gemini CLI workspace settings inside isolated temp worktree ONLY:
  // disable extensions/MCP/hooks/IDE integration, enforce billing overage "never",
  // and bind maxSessionTurns.
  const geminiDir = join(workspaceDir, '.gemini')
  await mkdir(geminiDir, { recursive: true })
  const excludedTools =
    spec.scope.readOnly || spec.scope.role === 'diagnostic_readonly'
      ? ['write_file', 'replace', 'run_shell_command']
      : ['google_web_search', 'web_fetch']
  const settingsObj: Record<string, unknown> = {
    mcpServers: {},
    hooksConfig: { enabled: false },
    ide: { enabled: false },
    billing: { overageStrategy: 'never' },
    security: { auth: { selectedType: 'oauth-personal' } },
    ...(spec.maxSessionTurns !== undefined ? { maxSessionTurns: spec.maxSessionTurns } : {}),
    tools: {
      exclude: excludedTools,
      ...(spec.mode === 'docker-container' ? { sandbox: 'docker' } : {}),
    },
    telemetry: { enabled: false },
  }
  const settingsRaw = JSON.stringify(settingsObj, null, 2) + '\n'
  const agentSettingsPath = join(geminiDir, 'settings.json')
  await writeFile(agentSettingsPath, settingsRaw, 'utf8')
  const agentSettingsHash = sha256Lf(settingsRaw)

  return {
    workspaceDir,
    baseCommit: spec.baseCommit,
    baselineRepoPath: repoRoot,
    usingGitWorktree,
    spec,
    agentSettingsPath,
    agentSettingsHash,
    async cleanup(): Promise<void> {
      if (usingGitWorktree) {
        await execFileAsync('git', ['-C', repoRoot, 'worktree', 'remove', '--force', workspaceDir], {
          timeout: 20_000,
        }).catch(() => undefined)
      }
      await rm(workspaceDir, { recursive: true, force: true }).catch(() => undefined)
    },
  }
}

/**
 * Inspects actual Git changes inside an isolated workspace, rejects scope violations,
 * binaries, symlinks, submodules, and Ownward settings tampering, and verifies clean patch
 * applicability against a fresh baseline worktree.
 */
export async function captureAndVerifyWorkspaceChanges(
  workspace: IsolatedAgentWorkspace,
): Promise<CapturedWorkspaceChanges> {
  const dir = workspace.workspaceDir
  const violations: string[] = []

  // Verify Ownward-written workspace .gemini/settings.json was not tampered with
  if (existsSync(workspace.agentSettingsPath)) {
    const currentSettings = await readFile(workspace.agentSettingsPath, 'utf8')
    if (sha256Lf(currentSettings) !== workspace.agentSettingsHash) {
      violations.push('Agent tampered with workspace .gemini/settings.json safeguard file.')
    }
  }

  // Parse porcelain entries carefully (`git status -uall --porcelain=v1 -z`)
  const { stdout: statusRaw } = await execFileAsync(
    'git',
    ['-C', dir, 'status', '-uall', '--porcelain=v1', '-z'],
    { timeout: 15_000, maxBuffer: 5 * 1024 * 1024 },
  )

  const createdFiles: string[] = []
  const modifiedFiles: string[] = []
  const deletedFiles: string[] = []
  const pathsToStage: string[] = []

  const tokens = statusRaw.split('\0').filter((t) => t.length > 0)
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i]
    if (!entry || entry.length < 4) continue
    const code = entry.slice(0, 2)
    const rawPath = entry.slice(3)
    const normPath = normalizeRepoRelativePath(rawPath)

    // Ignore untouched Ownward-injected workspace safeguard file & folder
    if (normPath === '.gemini' || normPath === '.gemini/settings.json') {
      continue
    }

    if (code.includes('R') || code.includes('C')) {
      const nextTok = tokens[i + 1]
      if (nextTok) {
        const oldNorm = normalizeRepoRelativePath(nextTok)
        const vOld = validatePathForRole(oldNorm, workspace.spec.scope)
        if (vOld) violations.push(vOld)
        i += 1
      }
    }

    const violation = validatePathForRole(normPath, workspace.spec.scope)
    if (violation) {
      violations.push(violation)
      continue
    }

    if (code === '??') {
      createdFiles.push(normPath)
    } else if (code.includes('D')) {
      deletedFiles.push(normPath)
    } else {
      modifiedFiles.push(normPath)
    }
    pathsToStage.push(normPath)
  }

  const changedFiles = [...new Set([...createdFiles, ...modifiedFiles, ...deletedFiles])].sort()

  if (violations.length > 0 || changedFiles.length === 0) {
    return {
      valid: false,
      changedFiles,
      createdFiles,
      modifiedFiles,
      deletedFiles,
      patch: '',
      violations:
        violations.length > 0
          ? violations
          : ['Agent made zero authorized repository file changes.'],
    }
  }

  // Stage ONLY validated paths (never `.gemini/`)
  await execFileAsync('git', ['-C', dir, 'add', '-A', '--', ...pathsToStage], {
    timeout: 15_000,
  })

  // Check staged tree for symlinks (120000), submodules (160000), or binary files
  const { stdout: stageTree } = await execFileAsync(
    'git',
    ['-C', dir, 'ls-files', '--stage', '--', ...pathsToStage],
    { timeout: 10_000 },
  )
  for (const line of stageTree.split(/\r?\n/)) {
    const m = line.match(/^(\d+)\s+[0-9a-f]+\s+\d+\t(.+)$/)
    if (!m) continue
    const mode = m[1]
    const filePath = m[2]
    if (mode === '120000') {
      violations.push(`Symlink changes are forbidden: "${filePath}"`)
    } else if (mode === '160000') {
      violations.push(`Submodule changes are forbidden: "${filePath}"`)
    }
  }

  const { stdout: numstat } = await execFileAsync(
    'git',
    ['-C', dir, 'diff', '--cached', '--numstat', '--', ...pathsToStage],
    { timeout: 10_000 },
  )
  for (const line of numstat.split(/\r?\n/)) {
    if (/^-\t-\t/.test(line)) {
      violations.push(`Unexpected binary file modification: "${line.slice(4)}"`)
    }
  }

  if (violations.length > 0) {
    return {
      valid: false,
      changedFiles,
      createdFiles,
      modifiedFiles,
      deletedFiles,
      patch: '',
      violations,
    }
  }

  const { stdout: patch } = await execFileAsync(
    'git',
    ['-C', dir, 'diff', '--cached', '--binary', '--', ...pathsToStage],
    { timeout: 15_000, maxBuffer: 10 * 1024 * 1024 },
  )

  if (!patch.trim()) {
    return {
      valid: false,
      changedFiles,
      createdFiles,
      modifiedFiles,
      deletedFiles,
      patch: '',
      violations: ['Staged changes produced an empty unified diff.'],
    }
  }

  // Independent fresh-worktree patch applicability verification
  const freshOk = await verifyPatchAppliesInFreshWorktree({
    baselineRepoPath: workspace.baselineRepoPath,
    baseCommit: workspace.baseCommit,
    patch,
  })
  if (!freshOk.ok) {
    return {
      valid: false,
      changedFiles,
      createdFiles,
      modifiedFiles,
      deletedFiles,
      patch: '',
      violations: [freshOk.reason ?? 'Captured patch failed fresh baseline git apply check.'],
    }
  }

  return {
    valid: true,
    changedFiles,
    createdFiles,
    modifiedFiles,
    deletedFiles,
    patch,
    violations: [],
  }
}

export async function verifyPatchAppliesInFreshWorktree(params: {
  readonly baselineRepoPath: string
  readonly baseCommit: string
  readonly patch: string
}): Promise<{ readonly ok: boolean; readonly reason?: string }> {
  const verifyDir = await mkdtemp(join(tmpdir(), 'ownward-verify-patch-'))
  const patchFile = join(verifyDir, 'candidate.patch')
  let usedWorktree = false
  try {
    const wtDir = join(verifyDir, 'wt')
    try {
      await execFileAsync(
        'git',
        ['-C', params.baselineRepoPath, 'worktree', 'add', '--detach', wtDir, params.baseCommit],
        { timeout: 25_000 },
      )
      usedWorktree = true
    } catch {
      await execFileAsync('git', ['clone', '--no-hardlinks', params.baselineRepoPath, wtDir], {
        timeout: 25_000,
      })
      await execFileAsync('git', ['-C', wtDir, 'checkout', params.baseCommit], {
        timeout: 15_000,
      }).catch(() => undefined)
    }

    await writeFile(patchFile, params.patch.replace(/\r\n/g, '\n'), 'utf8')
    await execFileAsync('git', ['-C', wtDir, 'apply', '--check', patchFile], {
      timeout: 15_000,
    })
    return { ok: true }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { ok: false, reason: `git apply --check failed: ${msg}` }
  } finally {
    if (usedWorktree) {
      await execFileAsync(
        'git',
        ['-C', params.baselineRepoPath, 'worktree', 'remove', '--force', join(verifyDir, 'wt')],
        { timeout: 15_000 },
      ).catch(() => undefined)
    }
    await rm(verifyDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

/**
 * Terminates a child process and all descendants across Windows (`taskkill /T /F`)
 * and POSIX (`SIGKILL`) cleanly.
 */
export async function killProcessTree(pid: number | undefined): Promise<void> {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return
  if (process.platform === 'win32') {
    await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      timeout: 10_000,
    }).catch(() => {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // already exited
      }
    })
    return
  }

  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // already exited
    }
  }
}
