import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { buildSearchFilters, type WebSearchFunction } from '~~/lib/core/web-search'
import { searchConstraintsSchema, resolveSearchPlan } from '~~/shared/utils/search-plan'
import type { WebSearchResult } from '~~/shared/types/types'
import { createStreamableMcpClient, readToolResult } from '~~/server/utils/mcp-streamable-client'

export const PARALLEL_SEARCH_ENDPOINT = 'https://search.parallel.ai/mcp'
const label = 'Parallel Search MCP'
const resultSchema = z.object({
  url: z.string().url(),
  title: z.string().nullish(),
  publish_date: z.string().nullish(),
  excerpts: z.array(z.string()),
  full_content: z.string().nullish(),
})
const payloadSchema = z.object({
  results: z.array(resultSchema),
  warnings: z
    .array(z.union([z.string(), z.object({ message: z.string() }).passthrough()]))
    .nullish(),
  errors: z.array(z.object({ url: z.string() }).passthrough()).nullish(),
})

function payload(value: unknown) {
  const data = payloadSchema.parse(readToolResult(value, label))
  if (data.warnings?.length)
    console.warn(
      '[Parallel Search MCP]',
      ...data.warnings.map((warning) => (typeof warning === 'string' ? warning : warning.message)),
    )
  return data
}

/** Each factory belongs to one research operation, including its recursive branches. */
export function createParallelWebSearch(config: { fetch?: typeof fetch } = {}): WebSearchFunction {
  const sessionId = randomUUID()
  const client = createStreamableMcpClient({
    label,
    endpoint: new URL(PARALLEL_SEARCH_ENDPOINT),
    fetch: config.fetch,
  })
  const sourceQueries = new Map<string, string[]>()

  async function call(
    name: 'web_search' | 'web_fetch',
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) {
    // Tool errors and malformed payloads only fail this call.
    return payload(await client.call(name, { ...args, session_id: sessionId }, signal))
  }

  const search: WebSearchFunction = async (query, options = {}) => {
    const constraints = searchConstraintsSchema.parse(options)
    const plan = resolveSearchPlan({
      ...constraints,
      query,
      researchGoal: options.researchGoal ?? '',
    })
    options.onNotice?.(buildSearchFilters('parallel', { ...options, ...plan }).limitations)
    const data = await call(
      'web_search',
      { objective: options.researchGoal?.trim() || query, search_queries: [query] },
      options.signal,
    )
    for (const result of data.results) {
      const queries = sourceQueries.get(result.url) ?? []
      if (!queries.includes(query)) queries.push(query)
      sourceQueries.set(result.url, queries)
    }
    return data.results
      .flatMap<WebSearchResult>((result) => {
        const content = result.excerpts.join('\n').trim()
        if (!content) return []
        return [
          {
            url: result.url,
            title: result.title ?? undefined,
            publishedAt: result.publish_date ?? undefined,
            content,
            sourceType: 'search-result',
          },
        ]
      })
      .slice(0, options.maxResults ?? 5)
  }
  search.provider = 'parallel'
  search.readSource = async (url, { signal }) => {
    const data = await call(
      'web_fetch',
      {
        urls: [url],
        ...(sourceQueries.has(url) ? { search_queries: sourceQueries.get(url) } : {}),
        full_content: true,
      },
      signal,
    )
    const result = data.results[0]
    if (!result?.full_content?.trim()) {
      if (data.errors?.length) throw new Error('Parallel Search MCP could not read the source URL.')
      return undefined
    }
    return {
      url,
      finalUrl: result.url,
      title: result.title ?? undefined,
      publishedAt: result.publish_date ?? undefined,
      content: result.full_content,
      sourceType: 'page',
    }
  }
  search.close = () => client.close()
  return search
}
