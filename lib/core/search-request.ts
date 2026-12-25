import type { ConfigWebSearchProvider } from '~~/shared/types/config'
import { isAbortError, throwIfAborted } from '~~/shared/utils/abort'
import { getSearchFailureReason } from '~~/shared/utils/search-failure'

export const SEARCH_REQUEST_TIMEOUT_MS = 25_000
const DEFAULT_MAX_RESULTS = 5
const MAX_ERROR_TEXT_LENGTH = 300

export function createSearchRequestSignal(callerSignal?: AbortSignal): AbortSignal {
  throwIfAborted(callerSignal)
  const timeout = AbortSignal.timeout(SEARCH_REQUEST_TIMEOUT_MS)
  return callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function trimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed || undefined
}

export function readHeaderApiKey(
  apiKey: string | undefined,
  label: string,
  missingMessage = `${label} API key not set`,
): string {
  const trimmed = apiKey?.trim()
  if (!trimmed) throw new Error(missingMessage)
  // fetch() echoes a rejected header value in its error, so never let it see one.
  if (!/^[\x21-\x7e]+$/.test(trimmed)) throw new Error(`${label} API key has invalid characters`)
  return trimmed
}

export function clampMaxResults(value: number | undefined, max?: number): number {
  const count =
    value !== undefined && Number.isFinite(value)
      ? Math.max(Math.trunc(value), 1)
      : DEFAULT_MAX_RESULTS
  return max !== undefined ? Math.min(count, max) : count
}

export function appendSiteClause(query: string, domains?: readonly string[]): string {
  if (!domains?.length) return query
  const clause = domains.map((d) => `site:${d}`).join(' OR ')
  return `${query} ${domains.length > 1 ? `(${clause})` : clause}`
}

/**
 * Redacts the exact API key BEFORE truncating to 300 characters so no prefix fragment survives.
 * Guards empty keys so `replaceAll('', ...)` can never corrupt every character boundary.
 */
export function redactProviderText(value: unknown, apiKey: string): string {
  if (typeof value !== 'string') return ''
  let redacted = value.trim()
  if (apiKey) {
    redacted = redacted.replaceAll(apiKey, '[redacted]')
    const encoded = encodeURIComponent(apiKey)
    if (encoded !== apiKey) redacted = redacted.replaceAll(encoded, '[redacted]')
  }
  return redacted.slice(0, MAX_ERROR_TEXT_LENGTH)
}

export class SearchProviderHttpError extends Error {
  readonly provider: ConfigWebSearchProvider
  readonly status: number
  readonly errorCode?: string

  constructor(
    provider: ConfigWebSearchProvider,
    message: string,
    status: number,
    errorCode?: string,
  ) {
    super(message)
    this.provider = provider
    this.status = status
    this.errorCode = errorCode
  }
}

export function getSearchFailureCode(source: unknown): 'ERR_NETWORK' | 'ETIMEDOUT' | undefined {
  const reason = getSearchFailureReason(source)
  if (reason === 'network') return 'ERR_NETWORK'
  if (reason === 'timeout') return 'ETIMEDOUT'
  return undefined
}

export function rethrowSanitizedSearchError(
  error: unknown,
  options: {
    provider: ConfigWebSearchProvider
    label: string
    apiKey: string
    signal?: AbortSignal
  },
): never {
  throwIfAborted(options.signal)
  if (isAbortError(error)) throw error
  const rawMessage = error instanceof Error ? error.message : 'Unknown error'
  const message = redactProviderText(rawMessage, options.apiKey) || 'Unknown error'
  if (error instanceof SearchProviderHttpError && error.provider === options.provider) {
    throw new SearchProviderHttpError(
      options.provider,
      `${options.label} Error: ${message}`,
      error.status,
      error.errorCode,
    )
  }
  const failure = new Error(`${options.label} Error: ${message}`)
  const code = getSearchFailureCode(error)
  if (code) Object.assign(failure, { code })
  throw failure
}
