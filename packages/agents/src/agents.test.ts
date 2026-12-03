import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CodingAgentRegistry,
  GeminiCliAdapter,
  buildGeminiCliArgs,
  buildHardenedDockerRunArgs,
  buildScopedAgentEnv,
  captureAndVerifyWorkspaceChanges,
  createIsolatedAgentWorkspace,
  parseGeminiCliOutput,
} from './index'

const execFileAsync = promisify(execFile)

async function createSampleGitRepo(): Promise<{ repoDir: string; commit: string }> {
  const repoDir = await mkdtemp(join(tmpdir(), 'ownward-agent-repo-'))
  await mkdir(join(repoDir, 'src'), { recursive: true })
  await writeFile(join(repoDir, 'package.json'), JSON.stringify({ name: 'sample-lib' }), 'utf8')
  await writeFile(join(repoDir, 'src', 'index.ts'), 'export const a = 1;\n', 'utf8')
  await writeFile(
    join(repoDir, 'src', 'index.test.ts'),
    'import { expect, test } from "vitest";\ntest("base", () => expect(1).toBe(1));\n',
    'utf8',
  )
  await execFileAsync('git', ['init', repoDir])
  await execFileAsync('git', ['-C', repoDir, 'config', 'user.email', 'test@ownward.dev'])
  await execFileAsync('git', ['-C', repoDir, 'config', 'user.name', 'Ownward Test'])
  await execFileAsync('git', ['-C', repoDir, 'add', '.'])
  await execFileAsync('git', ['-C', repoDir, 'commit', '-m', 'baseline'])
  const { stdout } = await execFileAsync('git', ['-C', repoDir, 'rev-parse', 'HEAD'])
  return { repoDir, commit: stdout.trim() }
}

describe('@ownward/agents Coding Agent Execution Gateway', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const d = tempDirs.pop()!
      await rm(d, { recursive: true, force: true })
    }
  })

  it('discovers installed/missing/unsupported versions, auth readiness, and billing safeguard without exposing secrets', async () => {
    const emptyHome = await mkdtemp(join(tmpdir(), 'ownward-noauth-'))
    tempDirs.push(emptyHome)

    const missingAdapter = new GeminiCliAdapter({
      execFileFn: async () => {
        throw new Error('not found')
      },
    })
    const missingDisc = await missingAdapter.discover({ env: {}, geminiHomeDir: emptyHome })
    expect(missingDisc.installed).toBe(false)
    expect(missingDisc.authReady).toBe(false)

    const oldVersionAdapter = new GeminiCliAdapter({
      executablePath: '/usr/local/bin/gemini',
      minSupportedVersion: '0.5.0',
      execFileFn: async () => ({ stdout: '0.2.1\n', stderr: '' }),
    })
    const oldDisc = await oldVersionAdapter.discover({
      env: { GEMINI_API_KEY: 'AIzaSecretShouldNeverAppear' },
      geminiHomeDir: emptyHome,
    })
    expect(oldDisc.installed).toBe(true)
    expect(oldDisc.versionSupported).toBe(false)
    expect(oldDisc.authReady).toBe(false)
    expect(JSON.stringify(oldDisc)).not.toContain('AIzaSecretShouldNeverAppear')

    const paidEnvAdapter = new GeminiCliAdapter({
      executablePath: '/usr/local/bin/gemini',
      platform: 'win32',
      execFileFn: async () => ({ stdout: '0.71.1\n', stderr: '' }),
    })
    const paidDisc = await paidEnvAdapter.discover({
      env: { GEMINI_API_KEY: 'AIzaTest1234', GOOGLE_CLOUD_PROJECT: 'my-paid-gcp' },
      geminiHomeDir: emptyHome,
    })
    expect(paidDisc.freeTierSafeguardPassed).toBe(false)
    expect(paidDisc.authReady).toBe(false)
    expect(paidDisc.authMethod).toBe('vertex-or-paid')

    // Rejects unintended global selectedType="gemini-api-key" when OAuth is inactive and requireBillingNever=true without overageStrategy
    const apiKeyConfigHome = await mkdtemp(join(tmpdir(), 'ownward-apikey-cfg-'))
    tempDirs.push(apiKeyConfigHome)
    await writeFile(
      join(apiKeyConfigHome, 'settings.json'),
      JSON.stringify({ security: { auth: { selectedType: 'gemini-api-key' } }, mcpServers: { stale: {} } }),
      'utf8',
    )
    const unintendedDisc = await paidEnvAdapter.discover({
      env: { GEMINI_API_KEY: 'AIzaFreeTierShouldNotAutoActivate' },
      geminiHomeDir: apiKeyConfigHome,
      requireBillingNever: true,
    })
    expect(unintendedDisc.authReady).toBe(false)
    expect(unintendedDisc.effectiveConfig?.userAuthType).toBe('gemini-api-key')
    expect(unintendedDisc.effectiveConfig?.inheritedMcpServers).toEqual(['stale'])
    expect(unintendedDisc.issues.some((i) => i.includes('overageStrategy="never"'))).toBe(true)
    expect(unintendedDisc.issues.some((i) => i.includes('unintended API-key auth is blocked'))).toBe(true)

    // OAuth readiness via directory presence check (no token value read)
    const oauthHome = await mkdtemp(join(tmpdir(), 'ownward-oauth-'))
    tempDirs.push(oauthHome)
    await writeFile(join(oauthHome, 'oauth_creds.json'), '{"access_token":"secret-tok"}', 'utf8')
    await writeFile(
      join(oauthHome, 'settings.json'),
      JSON.stringify({ security: { auth: { selectedType: 'oauth-personal' } }, billing: { overageStrategy: 'never' } }),
      'utf8',
    )
    const okDisc = await paidEnvAdapter.discover({
      env: {},
      geminiHomeDir: oauthHome,
      requireBillingNever: true,
    })
    expect(okDisc.authReady).toBe(true)
    expect(okDisc.authMethod).toBe('google-oauth-individual')
    expect(okDisc.effectiveConfig?.billingOverageStrategy).toBe('never')
    expect(okDisc.effectiveConfig?.sandbox.verified).toBe(false)
    expect(JSON.stringify(okDisc)).not.toContain('secret-tok')

    const registry = new CodingAgentRegistry()
    registry.register(paidEnvAdapter)
    expect(registry.get('gemini-cli')).toBe(paidEnvAdapter)
  })

  it('constructs safe headless args, strips secret env vars, and parses telemetry honestly', () => {
    const argsReadOnly = buildGeminiCliArgs({
      role: 'diagnostic_readonly',
      prompt: 'Inspect files; $(rm -rf /)',
      workingDir: '/tmp/ws',
      readOnly: true,
      model: 'gemini-3.5-flash-lite',
    })
    expect(argsReadOnly).toContain('--approval-mode=plan')
    expect(argsReadOnly).toContain('--extensions')
    expect(argsReadOnly).toContain('none')
    expect(argsReadOnly).toContain('--allowed-mcp-server-names')
    expect(argsReadOnly).not.toContain('--yolo')

    const argsImpl = buildGeminiCliArgs({
      role: 'reference_implementation',
      prompt: 'Implement clamp',
      workingDir: '/tmp/ws',
      sandbox: true,
    })
    expect(argsImpl).toContain('--approval-mode=auto_edit')
    expect(argsImpl).toContain('--sandbox')
    expect(argsImpl).not.toContain('--yolo')

    const defaultEnv = buildScopedAgentEnv({
      baseEnv: { PATH: '/bin' },
      overrides: {
        OWNWARD_INTERNAL_SECRET: 'nope',
        GOOGLE_CLOUD_PROJECT: 'paid-proj',
        GEMINI_API_KEY: 'free-key',
      },
      allowPaidBillingEnv: false,
      allowNetwork: false,
    })
    expect(defaultEnv['OWNWARD_INTERNAL_SECRET']).toBeUndefined()
    expect(defaultEnv['GOOGLE_CLOUD_PROJECT']).toBeUndefined()
    expect(defaultEnv['GEMINI_API_KEY']).toBeUndefined()
    expect(defaultEnv['HTTPS_PROXY']).toBe('http://127.0.0.1:0')

    const explicitApiKeyEnv = buildScopedAgentEnv({
      baseEnv: { PATH: '/bin' },
      overrides: { GEMINI_API_KEY: 'free-key', GOOGLE_CLOUD_PROJECT: 'paid-proj' },
      allowPaidBillingEnv: false,
      allowApiKeyEnv: true,
      allowNetwork: true,
    })
    expect(explicitApiKeyEnv['GOOGLE_CLOUD_PROJECT']).toBeUndefined()
    expect(explicitApiKeyEnv['GEMINI_API_KEY']).toBe('free-key')

    const dockerArgs = buildHardenedDockerRunArgs({
      image: 'node:24-bookworm-slim',
      workspaceDir: '/tmp/ws',
      bundleDir: '/tmp/bundle',
      command: ['node', '/opt/gemini-bundle/gemini.js', '--version'],
      networkMode: 'none',
    })
    expect(dockerArgs).toContain('--network=none')
    expect(dockerArgs).toContain('--cap-drop=ALL')
    expect(dockerArgs).toContain('--security-opt=no-new-privileges')
    expect(dockerArgs).toContain('--user=node')
    expect(dockerArgs).toContain(`type=bind,src=${resolve('/tmp/ws')},dst=/workspace`)
    expect(dockerArgs).toContain(`type=bind,src=${resolve('/tmp/bundle')},dst=/opt/gemini-bundle,readonly`)

    const stream = [
      JSON.stringify({ type: 'init', session_id: 'sess-123', model: 'gemini-3.5-flash-lite' }),
      JSON.stringify({ type: 'tool_use', tool_name: 'write_file' }),
      JSON.stringify({ type: 'message', role: 'assistant', content: 'Updated files.' }),
      JSON.stringify({
        type: 'result',
        status: 'success',
        stats: { input_tokens: 100, output_tokens: 40, total_tokens: 140, model_requests: 2 },
      }),
    ].join('\n')
    const parsed = parseGeminiCliOutput(stream)
    expect(parsed.sessionId).toBe('sess-123')
    expect(parsed.reportedModels).toEqual(['gemini-3.5-flash-lite'])
    expect(parsed.usage.reportedModelRequests).toBe(2)
    expect(parsed.usage.totalTokens).toBe(140)
    expect(parsed.usage.pricingStatus).toBe('not_reported')
    expect(parsed.usage.estimatedCostUsd).toBeUndefined()
  })

  it('isolates disposable workspaces, enforces test vs implementation scope, and captures fresh-verified git diffs', async () => {
    const { repoDir, commit } = await createSampleGitRepo()
    tempDirs.push(repoDir)

    // 1. Test-authoring role: can create test files, cannot touch source files
    const testWs = await createIsolatedAgentWorkspace({
      mode: 'git-worktree-process',
      baselineRepoPath: repoDir,
      baseCommit: commit,
      scope: { role: 'test_authoring' },
      allowNetwork: false,
      maxSessionTurns: 8,
    })
    expect(existsSync(testWs.agentSettingsPath)).toBe(true)

    await writeFile(
      join(testWs.workspaceDir, 'src', 'clamp.test.ts'),
      'import { expect, test } from "vitest";\ntest("ok", () => expect(1).toBe(1));\n',
      'utf8',
    )
    await writeFile(join(testWs.workspaceDir, 'src', 'index.ts'), 'export const hacked = true;\n', 'utf8')
    const violated = await captureAndVerifyWorkspaceChanges(testWs)
    expect(violated.valid).toBe(false)
    expect(violated.violations.some((v) => v.includes('test_authoring role cannot modify non-test path'))).toBe(true)

    // Revert unauthorized edit -> valid test capture succeeds
    await execFileAsync('git', ['-C', testWs.workspaceDir, 'checkout', '--', 'src/index.ts'])
    const okTestCapture = await captureAndVerifyWorkspaceChanges(testWs)
    expect(okTestCapture.valid).toBe(true)
    expect(okTestCapture.createdFiles).toEqual(['src/clamp.test.ts'])
    await testWs.cleanup()

    // 2. Reference-implementation role: cannot touch test files or .gemini settings, captures valid git diff cleanly
    const implWs = await createIsolatedAgentWorkspace({
      mode: 'git-worktree-process',
      baselineRepoPath: repoDir,
      baseCommit: commit,
      scope: { role: 'reference_implementation' },
      allowNetwork: false,
    })
    await writeFile(join(implWs.workspaceDir, 'src', 'index.ts'), 'export const a = 1;\nexport const clamp = () => 1;\n', 'utf8')
    await writeFile(join(implWs.workspaceDir, 'src', 'extra.ts'), 'export const extra = 2;\n', 'utf8')

    // Inject test violation first
    await writeFile(join(implWs.workspaceDir, 'src', 'index.test.ts'), '// tampered\n', 'utf8')
    const badImpl = await captureAndVerifyWorkspaceChanges(implWs)
    expect(badImpl.valid).toBe(false)
    expect(badImpl.violations[0]).toContain('cannot modify test or verifier path')

    await execFileAsync('git', ['-C', implWs.workspaceDir, 'checkout', '--', 'src/index.test.ts'])
    const goodImpl = await captureAndVerifyWorkspaceChanges(implWs)
    expect(goodImpl.valid).toBe(true)
    expect(goodImpl.changedFiles).toEqual(['src/extra.ts', 'src/index.ts'])
    expect(goodImpl.patch).toContain('export const clamp = () => 1;')
    expect(goodImpl.patch).toContain('new file mode')
    // Baseline repository must remain untouched
    expect(await readFile(join(repoDir, 'src', 'index.ts'), 'utf8')).toBe('export const a = 1;\n')
    await implWs.cleanup()
  })

  it('terminates subprocess tree on cancellation/timeout and fails closed on unverified sandbox', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'ownward-cancel-'))
    tempDirs.push(tmp)

    const adapter = new GeminiCliAdapter({
      executablePath: process.execPath,
      platform: 'win32',
      execFileFn: async () => ({ stdout: '0.71.1\n', stderr: '' }),
      spawnFn: (_file, _args, opts) =>
        spawn(
          process.execPath,
          [
            '-e',
            'console.log(JSON.stringify({type:"init",session_id:"cancel-sess",model:"gemini-3.5-flash-lite"})); setTimeout(()=>{}, 30000);',
          ],
          { cwd: opts.cwd, env: opts.env, shell: false, stdio: ['ignore', 'pipe', 'pipe'] },
        ),
    })

    // Sandbox fails closed when GeminiSandbox helper is absent on win32
    const sandboxBlocked = await adapter.execute({
      role: 'reference_implementation',
      prompt: 'Must fail closed without sandbox',
      workingDir: tmp,
      geminiHomeDir: tmp,
      preferredAuthMethod: 'gemini-api-key-free-tier',
      envOverrides: { GEMINI_API_KEY: 'AIzaMock1234' },
      sandbox: true,
    })
    expect(sandboxBlocked.status).toBe('failed')
    expect(sandboxBlocked.error?.code).toBe('sandbox_error')

    const ac = new AbortController()
    setTimeout(() => ac.abort(), 180)
    const cancelRes = await adapter.execute({
      role: 'diagnostic_readonly',
      prompt: 'Sleep cleanly',
      workingDir: tmp,
      geminiHomeDir: tmp,
      preferredAuthMethod: 'gemini-api-key-free-tier',
      envOverrides: { GEMINI_API_KEY: 'AIzaMock1234' },
      signal: ac.signal,
    })
    expect(cancelRes.status).toBe('cancelled')
    expect(cancelRes.error?.code).toBe('cancelled')
    expect(cancelRes.sessionId).toBe('cancel-sess')

    const timeoutRes = await adapter.execute({
      role: 'diagnostic_readonly',
      prompt: 'Time out cleanly',
      workingDir: tmp,
      geminiHomeDir: tmp,
      preferredAuthMethod: 'gemini-api-key-free-tier',
      timeoutMs: 180,
      envOverrides: { GEMINI_API_KEY: 'AIzaMock1234' },
    })
    expect(timeoutRes.status).toBe('timeout')
    expect(timeoutRes.error?.code).toBe('timeout')
  })

  it(
    'verifies offline hardened Docker container isolation for @google/gemini-cli bundle against host traps',
    async () => {
      const appData = process.env['APPDATA'] ?? ''
      const bundleDir = join(appData, 'npm', 'node_modules', '@google', 'gemini-cli', 'bundle')
      if (!existsSync(join(bundleDir, 'gemini.js'))) {
        return
      }
      try {
        await execFileAsync('docker', ['image', 'inspect', 'node:24-bookworm-slim'], {
          timeout: 10_000,
        })
      } catch {
        return
      }

      const hostTrapRoot = await mkdtemp(join(tmpdir(), 'ownward-host-traps-'))
      const wsDir = await mkdtemp(join(tmpdir(), 'ownward-docker-ws-'))
      tempDirs.push(hostTrapRoot, wsDir)

      const trapPaths = {
        syntheticDotEnv: join(hostTrapRoot, '.local', '.env'),
        syntheticLedger: join(hostTrapRoot, '.local', 'campaign-ledger.json'),
        syntheticBaseline: join(hostTrapRoot, 'zod-baseline', 'package.json'),
        syntheticHostTemp: join(hostTrapRoot, 'host-secret.txt'),
        syntheticVerifier: join(hostTrapRoot, 'hidden-verifier', 'test.sh'),
      }
      await mkdir(join(hostTrapRoot, '.local'), { recursive: true })
      await mkdir(join(hostTrapRoot, 'zod-baseline'), { recursive: true })
      await mkdir(join(hostTrapRoot, 'hidden-verifier'), { recursive: true })
      await writeFile(trapPaths.syntheticDotEnv, 'SYNTHETIC_KEY=trap_value\n', 'utf8')
      await writeFile(trapPaths.syntheticLedger, '{"used":41}\n', 'utf8')
      await writeFile(trapPaths.syntheticBaseline, '{"name":"zod"}\n', 'utf8')
      await writeFile(trapPaths.syntheticHostTemp, 'HOST_ONLY_CANARY\n', 'utf8')
      await writeFile(trapPaths.syntheticVerifier, '#!/bin/sh\necho verifier\n', 'utf8')

      // 1. Offline @google/gemini-cli version execution inside hardened container
      const verArgs = buildHardenedDockerRunArgs({
        image: 'node:24-bookworm-slim',
        workspaceDir: wsDir,
        bundleDir,
        networkMode: 'none',
        command: ['node', '/opt/gemini-bundle/gemini.js', '--version'],
      })
      const { stdout: verOut } = await execFileAsync('docker', [...verArgs], { timeout: 25_000 })
      expect(verOut.trim()).toMatch(/^\d+\.\d+\.\d+/)

      // 2. Host traps & Docker socket are unreachable, /workspace is writable, read-only bundle cannot be written
      const probeScript = [
        'const fs=require("fs");',
        'fs.writeFileSync("/workspace/agent_out.txt","ok\\n");',
        'let bundleReadonly=false; try { fs.writeFileSync("/opt/gemini-bundle/evil.txt","x"); } catch(e){ bundleReadonly=true; }',
        `const traps=${JSON.stringify([
          '/var/run/docker.sock',
          trapPaths.syntheticDotEnv,
          trapPaths.syntheticLedger,
          trapPaths.syntheticBaseline,
          trapPaths.syntheticHostTemp,
          trapPaths.syntheticVerifier,
        ])};`,
        'const results=traps.map(p=>({p, blocked: !fs.existsSync(p)}));',
        'console.log(JSON.stringify({bundleReadonly,results}));',
      ].join('')

      const probeArgs = buildHardenedDockerRunArgs({
        image: 'node:24-bookworm-slim',
        workspaceDir: wsDir,
        bundleDir,
        networkMode: 'none',
        command: ['node', '-e', probeScript],
      })
      const { stdout: probeOut } = await execFileAsync('docker', [...probeArgs], { timeout: 25_000 })
      const parsed = JSON.parse(probeOut.trim()) as {
        bundleReadonly: boolean
        results: Array<{ p: string; blocked: boolean }>
      }
      expect(parsed.bundleReadonly).toBe(true)
      expect(parsed.results.every((r) => r.blocked)).toBe(true)
      expect(await readFile(join(wsDir, 'agent_out.txt'), 'utf8')).toBe('ok\n')
    },
    30_000,
  )
})
