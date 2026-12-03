import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import {
  maskApiKey,
  type BillingTierDeclaration,
  type CredentialSource,
  type CredentialStatus,
} from '@ownward/core'

export interface CliCredentialResolution {
  readonly apiKey?: string
  readonly status: CredentialStatus
}

export interface ResolveGeminiCredentialOptions {
  readonly env?: Readonly<Record<string, string | undefined>>
  /** Explicitly opt in to reading `.local/.env` when running via CLI. */
  readonly loadLocalDotEnv?: boolean
  readonly dotEnvPath?: string
  readonly billingTier?: BillingTierDeclaration
}

/**
 * Finds `.local/.env` either in `cwd` or in an ancestor workspace directory
 * (stopping once `.git` workspace root is reached), without scanning unrelated directories.
 */
export function findWorkspaceLocalDotEnv(startDir: string = process.cwd()): string | undefined {
  let current = resolve(startDir)
  for (let depth = 0; depth < 6; depth++) {
    const candidate = join(current, '.local', '.env')
    if (existsSync(candidate)) {
      return candidate
    }
    if (existsSync(join(current, '.git'))) {
      break
    }
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return undefined
}

/**
 * Parses KEY=VALUE lines from an explicit `.env` file for documented Gemini keys only.
 */
function parseDotEnvGeminiKey(
  raw: string,
): { key: string; varName: 'GEMINI_API_KEY' | 'GOOGLE_API_KEY' } | undefined {
  const entries = new Map<string, string>()
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eqIdx = trimmed.indexOf('=')
    if (eqIdx <= 0) continue
    const name = trimmed.slice(0, eqIdx).trim()
    if (name !== 'GEMINI_API_KEY' && name !== 'GOOGLE_API_KEY') continue
    let val = trimmed.slice(eqIdx + 1).trim()
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1)
    }
    if (val.length > 0) {
      entries.set(name, val)
    }
  }

  const geminiKey = entries.get('GEMINI_API_KEY')
  if (geminiKey) return { key: geminiKey, varName: 'GEMINI_API_KEY' }

  const googleKey = entries.get('GOOGLE_API_KEY')
  if (googleKey) return { key: googleKey, varName: 'GOOGLE_API_KEY' }

  return undefined
}

/**
 * Resolves CLI credentials using Ownward's documented precedence policy:
 * 1. `GEMINI_API_KEY` environment variable
 * 2. `GOOGLE_API_KEY` environment variable
 * 3. Optional explicit `.local/.env` (`GEMINI_API_KEY`, then `GOOGLE_API_KEY`)
 *
 * Never logs or exposes the raw key in status metadata.
 */
export function resolveGeminiCliCredential(
  options: ResolveGeminiCredentialOptions = {},
): CliCredentialResolution {
  const env = options.env ?? process.env
  const billingTier = options.billingTier ?? 'unknown'

  const fromGeminiEnv = env['GEMINI_API_KEY']?.trim()
  if (fromGeminiEnv) {
    return {
      apiKey: fromGeminiEnv,
      status: {
        providerId: 'gemini',
        configured: true,
        source: 'env:GEMINI_API_KEY',
        maskedHint: maskApiKey(fromGeminiEnv),
        storageBackend: 'environment',
        billingTier,
      },
    }
  }

  const fromGoogleEnv = env['GOOGLE_API_KEY']?.trim()
  if (fromGoogleEnv) {
    return {
      apiKey: fromGoogleEnv,
      status: {
        providerId: 'gemini',
        configured: true,
        source: 'env:GOOGLE_API_KEY',
        maskedHint: maskApiKey(fromGoogleEnv),
        storageBackend: 'environment',
        billingTier,
      },
    }
  }

  if (options.loadLocalDotEnv) {
    const candidatePath = options.dotEnvPath
      ? resolve(options.dotEnvPath)
      : findWorkspaceLocalDotEnv()
    if (candidatePath && existsSync(candidatePath)) {
      const content = readFileSync(candidatePath, 'utf8')
      const parsed = parseDotEnvGeminiKey(content)
      if (parsed) {
        const source: CredentialSource = 'dotenv:.local/.env'
        return {
          apiKey: parsed.key,
          status: {
            providerId: 'gemini',
            configured: true,
            source,
            maskedHint: maskApiKey(parsed.key),
            storageBackend: 'environment',
            billingTier,
          },
        }
      }
    }
  }

  return {
    status: {
      providerId: 'gemini',
      configured: false,
      source: 'none',
      storageBackend: 'none',
      billingTier,
    },
  }
}
