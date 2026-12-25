import { abortable, throwIfAborted } from '~~/shared/utils/abort'
import type { ReadSourceFunction } from '~~/lib/core/read-source'
import {
  createSearchRequestSignal,
  readHeaderApiKey,
  redactProviderText,
  rethrowSanitizedSearchError,
  SearchProviderHttpError,
  trimmedString,
} from '~~/lib/core/search-request'
import type { WebSearchConfig, WebSearchOptions } from '~~/lib/core/web-search'
import type { SearchLimitation } from '~~/shared/utils/search-plan'
import { isReadableUrl } from '~~/shared/utils/source-url'
import type { WebSearchResult } from '~~/shared/types/types'

/**
 * Keenable search and page reading.
 *
 * Two endpoint pairs, selected by the presence of an API key:
 * - Keyed: `POST /v1/search` and `POST /v1/fetch` with `X-API-Key`
 * - Keyless: `POST /v1/search/public` and `POST /v1/fetch/public` with an
 *   `X-Keenable-Title` header naming the app (shared per-IP limit)
 *
 * Search returns `{ results: [{ url, title, description, snippet, published_at }] }`;
 * fetch returns `{ results: [{ url, title, content }] }` with the page as markdown.
 * Ref: https://docs.keenable.ai/api-reference/fetch-post
 */
export const KEENABLE_API_BASE = 'https://api.keenable.ai/v1'
const KEENABLE_APP_TITLE = 'deepfolio'
const MAX_RESULTS = 50
const READ_TIMEOUT_MS = 15_000

/** Single item from the Keenable search API `results` array. */
interface KeenableSearchResult {
  url?: string
  title?: string
  description?: string
  snippet?: string
  published_at?: string
}

export interface KeenableFilters {
  site?: string
  published_after?: string
  published_before?: string
}

function headers(apiKey?: string): Record<string, string> {
  return apiKey
    ? { 'X-API-Key': apiKey, Accept: 'application/json' }
    : { 'X-Keenable-Title': KEENABLE_APP_TITLE, Accept: 'application/json' }
}

function endpoint(path: 'search' | 'fetch', apiKey?: string) {
  return `${KEENABLE_API_BASE}/${path}${apiKey ? '' : '/public'}`
}

async function errorMessage(response: Response, apiKey: string) {
  let message = `HTTP ${response.status}`
  try {
    const body = (await response.json()) as { message?: string; error?: string }
    const detail = redactProviderText(body.message || body.error, apiKey)
    if (detail) message = `${message}: ${detail}`
  } catch {
    // Body is not JSON; keep the status-only message.
  }
  return message
}

/** Native site and publish-date filters; news intent, several domains and language are not mapped. */
export function buildKeenableFilters(options: WebSearchOptions): {
  keenable: KeenableFilters
  limitations: SearchLimitation[]
} {
  const keenable: KeenableFilters = {}
  const limitations: SearchLimitation[] = []
  if (options.intent === 'news') limitations.push('news')
  if (options.startDate || options.endDate) {
    if (options.startDate) keenable.published_after = options.startDate
    // Keenable interprets a date-only upper bound as the end of that day in UTC.
    if (options.endDate) keenable.published_before = options.endDate
  } else if (options.timeRange) {
    keenable.published_after = { day: '1d', week: '7d', month: '1mo', year: '1y' }[
      options.timeRange
    ]
  }
  const domains = options.includeDomains ?? []
  if (domains.length === 1) keenable.site = domains[0]
  else if (domains.length > 1) limitations.push('domains')
  if (options.lang) limitations.push('language')
  return { keenable, limitations }
}

export async function searchWithKeenable(
  config: WebSearchConfig,
  query: string,
  options: WebSearchOptions,
): Promise<WebSearchResult[]> {
  const rawKey = config.apiKey?.trim()
  const apiKey = rawKey ? readHeaderApiKey(rawKey, 'Keenable') : ''
  const key = apiKey || undefined
  const maxResults = options.maxResults ?? 5
  const body = {
    query,
    max_results: Math.min(Math.max(maxResults, 1), MAX_RESULTS),
    ...buildKeenableFilters(options).keenable,
  }
  const signal = createSearchRequestSignal(options.signal)

  try {
    const doFetch = config.fetch ?? fetch
    const response = await abortable(
      doFetch(endpoint('search', key), {
        method: 'POST',
        headers: { ...headers(key), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
        signal,
      }),
      signal,
    )
    if (!response.ok) {
      throw new SearchProviderHttpError(
        'keenable',
        `Keenable search failed (${key ? 'keyed' : 'keyless'}): ${await abortable(errorMessage(response, apiKey), signal)}`,
        response.status,
      )
    }

    const data = (await abortable(response.json(), signal)) as { results?: KeenableSearchResult[] }
    return (data.results ?? [])
      .flatMap<WebSearchResult>((r) => {
        const content = (r.snippet || r.description || '').trim()
        if (!r.url || !isReadableUrl(r.url) || !content) return []
        return [
          {
            content,
            sourceType: 'search-result',
            url: r.url,
            ...(r.title ? { title: r.title } : {}),
            ...(r.published_at ? { publishedAt: r.published_at } : {}),
          },
        ]
      })
      .slice(0, maxResults)
  } catch (error: unknown) {
    rethrowSanitizedSearchError(error, {
      provider: 'keenable',
      label: 'Keenable',
      apiKey,
      signal,
    })
  }
}

/** Read one page as markdown through Keenable's fetch endpoint. */
export function createKeenableReadSource(config: WebSearchConfig): ReadSourceFunction {
  return async (url, { signal }) => {
    const rawKey = config.apiKey?.trim()
    const apiKey = rawKey ? readHeaderApiKey(rawKey, 'Keenable') : ''
    const key = apiKey || undefined
    const doFetch = config.fetch ?? fetch
    const requestSignal = AbortSignal.any([
      AbortSignal.timeout(READ_TIMEOUT_MS),
      ...(signal ? [signal] : []),
    ])
    const response = await abortable(
      doFetch(endpoint('fetch', key), {
        method: 'POST',
        headers: { ...headers(key), 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls: [url] }),
        redirect: 'error',
        signal: requestSignal,
      }),
      signal,
    ).catch((error: unknown) => {
      rethrowSanitizedSearchError(error, {
        provider: 'keenable',
        label: 'Keenable',
        apiKey,
        signal,
      })
    })
    if (!response.ok) {
      throw new SearchProviderHttpError(
        'keenable',
        `Keenable fetch failed: ${await abortable(errorMessage(response, apiKey), signal)}`,
        response.status,
      )
    }
    const body = (await abortable(response.json(), signal)) as {
      results?: {
        url?: string
        title?: string
        content?: string
        error?: { message?: string; error?: string }
      }[]
    }
    const data = body.results?.[0]
    if (data?.error) {
      const detail = redactProviderText(data.error.message || data.error.error, apiKey)
      throw new SearchProviderHttpError(
        'keenable',
        `Keenable fetch failed: ${detail || 'page error'}`,
        502,
      )
    }
    if (!data?.content?.trim()) return undefined
    const rawFinalUrl = trimmedString(data.url)
    if (rawFinalUrl && !isReadableUrl(rawFinalUrl)) return undefined
    return {
      url,
      ...(rawFinalUrl ? { finalUrl: rawFinalUrl } : {}),
      ...(data.title ? { title: data.title } : {}),
      content: data.content,
      sourceType: 'page',
    }
  }
}
