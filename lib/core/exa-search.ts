import type { ReadSourceFunction } from '~~/lib/core/read-source'
import {
  clampMaxResults,
  createSearchRequestSignal,
  getSearchFailureCode,
  readHeaderApiKey,
  redactProviderText,
  rethrowSanitizedSearchError,
  SearchProviderHttpError,
  trimmedString,
} from '~~/lib/core/search-request'
import type { WebSearchConfig, WebSearchOptions } from '~~/lib/core/web-search'
import type { WebSearchResult } from '~~/shared/types/types'
import { abortable, isAbortError, isTimeoutError, throwIfAborted } from '~~/shared/utils/abort'
import type { SearchLimitation } from '~~/shared/utils/search-plan'
import { isReadableUrl } from '~~/shared/utils/source-url'

export const EXA_API_BASE = 'https://api.exa.ai'
const MAX_RESULTS = 100
const DAYS_BY_TIME_RANGE = { day: 1, week: 7, month: 30, year: 365 }
const DAY_MS = 86_400_000

interface ExaFilters {
  category?: 'news'
  startPublishedDate?: string
  endPublishedDate?: string
  includeDomains?: string[]
}

interface ExaResponse {
  results?: {
    url?: string
    title?: string
    publishedDate?: string
    highlights?: string[]
    text?: string
  }[]
  statuses?: { status: string }[]
}

export function isExaKeyError(error: unknown) {
  return (
    error instanceof SearchProviderHttpError &&
    error.provider === 'exa' &&
    [401, 402, 403].includes(error.status)
  )
}

export function buildExaFilters(options: WebSearchOptions): {
  exa: ExaFilters
  limitations: SearchLimitation[]
} {
  const exa: ExaFilters = {}
  if (options.intent === 'news') exa.category = 'news'
  if (options.includeDomains?.length) exa.includeDomains = options.includeDomains
  if (options.startDate || options.endDate) {
    if (options.startDate) exa.startPublishedDate = `${options.startDate}T00:00:00.000Z`
    if (options.endDate) exa.endPublishedDate = `${options.endDate}T23:59:59.999Z`
  } else if (options.timeRange) {
    const days = DAYS_BY_TIME_RANGE[options.timeRange]
    exa.startPublishedDate = new Date(Date.now() - days * DAY_MS).toISOString()
  }
  return { exa, limitations: options.lang ? ['language'] : [] }
}

async function requestExa(
  config: WebSearchConfig,
  endpoint: 'search' | 'contents',
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<ExaResponse> {
  throwIfAborted(signal)
  const apiKey = readHeaderApiKey(config.apiKey, 'Exa', 'Exa API key is required')

  const doFetch = config.fetch ?? fetch
  try {
    const response = await abortable(
      doFetch(`${EXA_API_BASE}/${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
        body: JSON.stringify(body),
        redirect: 'error',
        signal,
      }),
      signal,
    )
    if (!response.ok) {
      const data = await abortable(response.json(), signal).catch(() => undefined)
      throwIfAborted(signal)
      const detail = typeof data?.error === 'string' ? redactProviderText(data.error, apiKey) : ''
      throw new SearchProviderHttpError(
        'exa',
        `Exa ${endpoint} failed: HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
        response.status,
      )
    }
    return await abortable(response.json(), signal)
  } catch (error: unknown) {
    throwIfAborted(signal)
    if (isAbortError(error) || isTimeoutError(error)) throw error
    if (error instanceof SearchProviderHttpError && error.provider === 'exa') throw error
    if (error instanceof TypeError) {
      const message = redactProviderText(error.message, apiKey) || 'Unknown error'
      const failure = new TypeError(`Exa Error: ${message}`)
      const code = getSearchFailureCode(error)
      if (code) Object.assign(failure, { code })
      throw failure
    }
    rethrowSanitizedSearchError(error, {
      provider: 'exa',
      label: 'Exa',
      apiKey,
      signal,
    })
  }
}

export async function searchWithExa(
  config: WebSearchConfig,
  query: string,
  options: WebSearchOptions,
): Promise<WebSearchResult[]> {
  const numResults = clampMaxResults(options.maxResults, MAX_RESULTS)
  const { results } = await requestExa(
    config,
    'search',
    {
      query,
      type: 'auto',
      numResults,
      contents: { highlights: true },
      ...buildExaFilters(options).exa,
    },
    createSearchRequestSignal(options.signal),
  )
  return (results ?? [])
    .flatMap<WebSearchResult>((result) => {
      const highlights = result.highlights
        ?.map((text) => text.trim())
        .filter(Boolean)
        .join('\n')
      const content = highlights || result.text?.trim()
      if (!result.url || !isReadableUrl(result.url) || !content) return []
      return [
        {
          url: result.url,
          title: result.title,
          publishedAt: result.publishedDate,
          content,
          sourceType: 'search-result',
        },
      ]
    })
    .slice(0, numResults)
}

export function createExaReadSource(config: WebSearchConfig): ReadSourceFunction {
  return async (url, { signal }) => {
    const { results, statuses } = await requestExa(
      config,
      'contents',
      { urls: [url], text: { verbosity: 'compact' }, livecrawlTimeout: 15_000 },
      signal,
    )
    if (statuses?.some(({ status }) => status === 'error')) return undefined
    const result = results?.[0]
    if (!result?.text?.trim()) return undefined
    const rawFinalUrl = trimmedString(result.url)
    if (rawFinalUrl && !isReadableUrl(rawFinalUrl)) return undefined
    return {
      url,
      ...(rawFinalUrl ? { finalUrl: rawFinalUrl } : {}),
      title: result.title,
      content: result.text,
      sourceType: 'page',
    }
  }
}
