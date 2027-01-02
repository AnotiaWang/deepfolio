import {
  appendSiteClause,
  clampMaxResults,
  createSearchRequestSignal,
  isRecord,
  readHeaderApiKey,
  redactProviderText,
  rethrowSanitizedSearchError,
  SearchProviderHttpError,
  trimmedString,
} from '~~/lib/core/search-request'
import type { WebSearchConfig, WebSearchOptions } from '~~/lib/core/web-search'
import type { WebSearchResult } from '~~/shared/types/types'
import { abortable, throwIfAborted } from '~~/shared/utils/abort'
import type { SearchLimitation } from '~~/shared/utils/search-plan'
import { isReadableUrl } from '~~/shared/utils/source-url'

export const AUTOMATIO_SEARCH_URL = 'https://automatio.ai/api/v1/tools/web_search'

/**
 * The API takes a language, but no time range, date window or news intent.
 * It refuses the code `zh`, so a Chinese search goes without a language.
 */
export function buildAutomatioFilters(options: WebSearchOptions) {
  const automatio: Record<string, string> = {}
  const limitations: SearchLimitation[] = []
  if (options.lang === 'zh') limitations.push('language')
  else if (options.lang) automatio.language = options.lang
  if (options.intent === 'news') limitations.push('news')
  if (options.timeRange || options.startDate || options.endDate) limitations.push('time')
  return { automatio, limitations }
}

/** Ref: https://automatio.ai/api-docs */
export async function searchWithAutomatio(
  config: WebSearchConfig,
  query: string,
  options: WebSearchOptions,
): Promise<WebSearchResult[]> {
  const apiKey = readHeaderApiKey(config.apiKey, 'Automatio')
  const maxResults = clampMaxResults(options.maxResults)
  const signal = createSearchRequestSignal(options.signal)

  try {
    const doFetch = config.fetch ?? fetch
    const response = await abortable(
      doFetch(AUTOMATIO_SEARCH_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          query: appendSiteClause(query, options.includeDomains),
          ...buildAutomatioFilters(options).automatio,
        }),
        redirect: 'error',
        signal,
      }),
      signal,
    )

    if (!response.ok) {
      let parsed: unknown
      try {
        parsed = await abortable(response.json(), signal)
      } catch (error) {
        throwIfAborted(signal)
        if (!(error instanceof SyntaxError)) throw error
      }
      const detail = isRecord(parsed) ? redactProviderText(parsed.error, apiKey) : ''
      throw new SearchProviderHttpError(
        'automatio',
        detail || `HTTP ${response.status}`,
        response.status,
      )
    }

    const parsed: unknown = await abortable(response.json(), signal)
    const data = isRecord(parsed) ? parsed.data : undefined
    if (!isRecord(data) || !Array.isArray(data.results)) {
      throw new Error('unexpected response shape')
    }

    // The API has no count parameter, so the cap is applied here.
    return data.results
      .flatMap((r): WebSearchResult[] => {
        if (!isRecord(r)) return []
        const url = trimmedString(r.url)
        const content = trimmedString(r.description)
        if (!url || !isReadableUrl(url) || !content) return []
        const title = trimmedString(r.title)
        const publishedAt = trimmedString(r.date)
        return [
          {
            content,
            sourceType: 'search-result' as const,
            url,
            ...(title ? { title } : {}),
            ...(publishedAt ? { publishedAt } : {}),
          },
        ]
      })
      .slice(0, maxResults)
  } catch (error: unknown) {
    rethrowSanitizedSearchError(error, {
      provider: 'automatio',
      label: 'Automatio',
      apiKey,
      signal,
    })
  }
}
