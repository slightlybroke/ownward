export type CredentialSource =
  | 'env:GEMINI_API_KEY'
  | 'env:GOOGLE_API_KEY'
  | 'dotenv:.local/.env'
  | 'safeStorage'
  | 'none'

/** User-declared billing tier preference. Never inferred from key format. */
export type BillingTierDeclaration = 'unknown' | 'free' | 'paid'

export interface CredentialStatus {
  readonly providerId: string
  readonly configured: boolean
  readonly source: CredentialSource
  /** Masked preview showing only last 4 characters when configured, never the secret. */
  readonly maskedHint?: string
  readonly storageBackend: 'electron-safeStorage' | 'environment' | 'none'
  readonly billingTier: BillingTierDeclaration
  readonly updatedAt?: string
}

export interface ProviderPrivacyNotice {
  readonly providerId: string
  readonly billingTier: BillingTierDeclaration
  readonly summary: string
  readonly paidTierGuidance: string
  readonly sourceUrl: string
}

/**
 * Produces a safe masked display hint (e.g., "••••ab12") without exposing secrets.
 */
export function maskApiKey(secret: string): string {
  const trimmed = secret.trim()
  if (trimmed.length <= 4) {
    return '••••'
  }
  return `••••${trimmed.slice(-4)}`
}

/**
 * Redacts common API key formats, auth headers, and query secrets from strings.
 */
export function redactSensitiveText(text: string): string {
  return text
    .replace(/([?&]key=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/(x-goog-api-key\s*[:=]\s*)[^\s"';,}]+/gi, '$1[REDACTED]')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED]')
    .replace(/\b(AIza[A-Za-z0-9_-]{12,})\b/g, '[REDACTED_KEY]')
    .replace(/\b(sk-[A-Za-z0-9_-]{12,})\b/g, '[REDACTED_KEY]')
    .replace(/((?:GEMINI_API_KEY|GOOGLE_API_KEY|API_KEY|SECRET|TOKEN)\s*[=:]\s*)[^\s"']+/gi, '$1[REDACTED]')
}
