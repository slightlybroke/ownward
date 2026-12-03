import { ApiError } from '@google/genai'
import { NormalizedProviderError, redactSensitiveText } from '@ownward/core'

export function isAbortLikeError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === 'AbortError') return true
  if (err instanceof Error && (err.name === 'AbortError' || /abort(ed)?/i.test(err.message))) {
    return true
  }
  return false
}

export function isTimeoutLikeError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === 'TimeoutError') return true
  if (
    err instanceof Error &&
    (err.name === 'TimeoutError' || /timeout|timed out|ETIMEDOUT/i.test(err.message))
  ) {
    return true
  }
  return false
}

/**
 * Extracts a retry delay in milliseconds from `Retry-After` HTTP headers
 * (numeric seconds or HTTP-date) or Google API error message hints.
 */
export function extractRetryAfterMs(err: unknown, nowMs: number = Date.now()): number | undefined {
  if (typeof err !== 'object' || err === null) return undefined
  const record = err as Record<string, unknown>

  const headersObj =
    (record['headers'] as Record<string, unknown> | Headers | undefined) ??
    ((record['response'] as Record<string, unknown> | undefined)?.['headers'] as
      | Record<string, unknown>
      | Headers
      | undefined)

  let rawHeader: string | null | undefined
  if (headersObj) {
    if (typeof (headersObj as Headers).get === 'function') {
      rawHeader = (headersObj as Headers).get('retry-after')
    } else {
      const map = headersObj as Record<string, unknown>
      const val = map['retry-after'] ?? map['Retry-After']
      if (typeof val === 'string' || typeof val === 'number') {
        rawHeader = String(val)
      }
    }
  }

  if (rawHeader) {
    const trimmed = rawHeader.trim()
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      return Math.max(0, Math.round(parseFloat(trimmed) * 1000))
    }
    const parsedDate = Date.parse(trimmed)
    if (!Number.isNaN(parsedDate)) {
      return Math.max(0, parsedDate - nowMs)
    }
  }

  const msg = err instanceof Error ? err.message : ''
  const secMatch =
    msg.match(/retry\s*(?:in|after)\s*(\d+(?:\.\d+)?)\s*s/i) ??
    msg.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i)
  if (secMatch?.[1]) {
    return Math.max(0, Math.round(parseFloat(secMatch[1]) * 1000))
  }

  return undefined
}

/**
 * Normalizes any Gemini SDK, HTTP, cancellation, or schema error into Ownward's
 * provider-independent error model while redacting potential secrets.
 */
export function normalizeGeminiError(err: unknown): NormalizedProviderError {
  if (err instanceof NormalizedProviderError) {
    return err
  }

  if (isTimeoutLikeError(err)) {
    const msg = redactSensitiveText(err instanceof Error ? err.message : String(err))
    return new NormalizedProviderError({
      code: 'timeout',
      providerId: 'gemini',
      retryable: true,
      uncertainBilling: true,
      cause: err,
      message: `Gemini request timed out (provider-side token usage may still have occurred): ${msg}`,
    })
  }

  if (isAbortLikeError(err)) {
    return new NormalizedProviderError({
      code: 'cancelled',
      providerId: 'gemini',
      retryable: false,
      uncertainBilling: true,
      cause: err,
      message:
        'Gemini request was cancelled (in-flight provider processing may still be billed).',
    })
  }

  if (
    err instanceof ApiError ||
    (err instanceof Error && 'status' in err && typeof (err as { status?: unknown }).status === 'number')
  ) {
    const status = (err as { status: number }).status
    const safeMsg = redactSensitiveText(err instanceof Error ? err.message : String(err))
    const retryAfterMs = extractRetryAfterMs(err)

    if (status === 401 || /API_KEY_INVALID|invalid api key|unauthenticated/i.test(safeMsg)) {
      return new NormalizedProviderError({
        code: 'invalid_credentials',
        providerId: 'gemini',
        retryable: false,
        httpStatus: status,
        cause: err,
        message: `Invalid Gemini API credentials: ${safeMsg}`,
      })
    }

    if (status === 403 || /PERMISSION_DENIED|access denied|not authorized/i.test(safeMsg)) {
      return new NormalizedProviderError({
        code: 'unauthorized_model',
        providerId: 'gemini',
        retryable: false,
        httpStatus: status,
        cause: err,
        message: `Model or API operation is not authorized for this account: ${safeMsg}`,
      })
    }

    if (status === 404 || /not found|retired|deprecated|shut down/i.test(safeMsg)) {
      const retired = /retired|deprecated|shut down|no longer available/i.test(safeMsg)
      return new NormalizedProviderError({
        code: retired ? 'model_retired' : 'unauthorized_model',
        providerId: 'gemini',
        retryable: false,
        httpStatus: status,
        cause: err,
        message: `Requested Gemini model is unavailable or retired: ${safeMsg}`,
      })
    }

    if (status === 429) {
      const quotaExhausted = /quota|exceeded your current quota|billing|spend limit/i.test(safeMsg)
      return new NormalizedProviderError({
        code: quotaExhausted ? 'quota_exhausted' : 'rate_limited',
        providerId: 'gemini',
        retryable: !quotaExhausted,
        httpStatus: status,
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        cause: err,
        message: quotaExhausted
          ? `Gemini quota or billing limit exhausted: ${safeMsg}`
          : `Gemini rate limit hit: ${safeMsg}`,
      })
    }

    if (status === 400) {
      const contextLimit = /token limit|context length|exceeds the maximum number of tokens/i.test(
        safeMsg,
      )
      return new NormalizedProviderError({
        code: contextLimit ? 'context_limit_exceeded' : 'invalid_request',
        providerId: 'gemini',
        retryable: false,
        httpStatus: status,
        cause: err,
        message: contextLimit
          ? `Input exceeded Gemini context limit: ${safeMsg}`
          : `Gemini rejected the request as invalid: ${safeMsg}`,
      })
    }

    if (status === 503) {
      return new NormalizedProviderError({
        code: 'provider_overloaded',
        providerId: 'gemini',
        retryable: true,
        httpStatus: status,
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        cause: err,
        message: `Gemini model temporarily overloaded (HTTP 503): ${safeMsg}`,
      })
    }

    if (status === 408 || status >= 500) {
      return new NormalizedProviderError({
        code: 'transient_provider_error',
        providerId: 'gemini',
        retryable: true,
        httpStatus: status,
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        cause: err,
        message: `Temporary Gemini server error (HTTP ${status}): ${safeMsg}`,
      })
    }

    return new NormalizedProviderError({
      code: 'provider_error',
      providerId: 'gemini',
      retryable: false,
      httpStatus: status,
      cause: err,
      message: `Gemini API error (HTTP ${status}): ${safeMsg}`,
    })
  }

  const safeMsg = redactSensitiveText(err instanceof Error ? err.message : String(err))
  return new NormalizedProviderError({
    code: 'provider_error',
    providerId: 'gemini',
    retryable: false,
    cause: err,
    message: `Gemini request failed: ${safeMsg}`,
  })
}
