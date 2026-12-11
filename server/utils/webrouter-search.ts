import { z } from 'zod'
import { buildSearchFilters, type WebSearchFunction } from '~~/lib/core/web-search'
import { searchConstraintsSchema, resolveSearchPlan } from '~~/shared/utils/search-plan'
import { isReadableUrl } from '~~/shared/utils/source-url'
import type { WebSearchResult } from '~~/shared/types/types'
import { createStreamableMcpClient, readToolResult } from '~~/server/utils/mcp-streamable-client'

/**
 * WebRouter search and page reading through a WebRouter MCP server the operator runs,
 * e.g. `uvx --from "webrouter[mcp]" web-router-mcp --transport http`.
 *
 * The server routes each call to a backend it holds a key for, or to its keyless
 * backends when it holds none. Keys live in the server's own environment; this
 * adapter only sends the optional bearer token (`WEB_ROUTER_MCP_TOKEN` on the server).
 * Ref: https://docs.webrouter.net/mcp-server
 */
export const WEBROUTER_DEFAULT_MCP_URL = 'http://127.0.0.1:8000/mcp'
const label = 'WebRouter MCP'
const defaultResults = 5
const maxResultsLimit = 20
const documentSchema = z.object({
  url: z.string(),
  title: z.string().nullish(),
  content: z.string().nullish(),
})
const searchPayloadSchema = z.object({ results: z.array(documentSchema).default([]) })
const extractPayloadSchema = z.object({ documents: z.array(documentSchema).default([]) })

function payload<T extends z.ZodTypeAny>(value: unknown, schema: T): z.infer<T> {
  return schema.parse(readToolResult(value, label))
}

export type WebRouterSearchConfig = {
  /** Streamable HTTP endpoint of the WebRouter MCP server. */
  apiBase?: string
  /** Bearer token the server was started with, if any. */
  apiKey?: string
  fetch?: typeof fetch
}

export function resolveWebRouterMcpUrl(apiBase?: string) {
  return apiBase?.trim() || WEBROUTER_DEFAULT_MCP_URL
}

/** Parses the configured endpoint; returns `undefined` unless it is an http(s) URL. */
export function parseWebRouterMcpUrl(apiBase?: string): URL | undefined {
  const endpoint = URL.parse(resolveWebRouterMcpUrl(apiBase))
  return endpoint && ['http:', 'https:'].includes(endpoint.protocol) ? endpoint : undefined
}

function invalidEndpointError() {
  return new Error(
    'WebRouter MCP URL is invalid: set NUXT_WEB_SEARCH_API_BASE to an http(s) URL such as ' +
      `${WEBROUTER_DEFAULT_MCP_URL}.`,
  )
}

function clampMaxResults(value: number | undefined) {
  if (value === undefined || !Number.isFinite(value)) return defaultResults
  return Math.min(Math.max(Math.trunc(value), 1), maxResultsLimit)
}

/** Each factory belongs to one research operation, including its recursive branches. */
export function createWebRouterWebSearch(config: WebRouterSearchConfig = {}): WebSearchFunction {
  const endpoint = parseWebRouterMcpUrl(config.apiBase)
  const token = config.apiKey?.trim()
  const client = endpoint
    ? createStreamableMcpClient({
        label,
        endpoint,
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        fetch: config.fetch,
      })
    : undefined

  async function call(
    name: 'search' | 'extract',
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) {
    // A fresh error per call, so each failure carries its own stack.
    if (!client) throw invalidEndpointError()
    return client.call(name, args, signal)
  }

  const search: WebSearchFunction = async (query, options = {}) => {
    const constraints = searchConstraintsSchema.parse(options)
    const plan = resolveSearchPlan({
      ...constraints,
      query,
      researchGoal: options.researchGoal ?? '',
    })
    options.onNotice?.(buildSearchFilters('webrouter', { ...options, ...plan }).limitations)
    const maxResults = clampMaxResults(options.maxResults)
    const data = payload(
      await call(
        'search',
        { query, max_results: maxResults, search_depth: 'lite', data_apis: false },
        options.signal,
      ),
      searchPayloadSchema,
    )
    return data.results
      .flatMap<WebSearchResult>((result) => {
        const content = result.content?.trim()
        if (!content || !isReadableUrl(result.url)) return []
        return [
          {
            url: result.url,
            title: result.title ?? undefined,
            content,
            sourceType: 'search-result',
          },
        ]
      })
      .slice(0, maxResults)
  }
  search.provider = 'webrouter'
  search.readSource = async (url, { signal }) => {
    const data = payload(
      await call('extract', { urls: [url], format: 'markdown', data_apis: false }, signal),
      extractPayloadSchema,
    )
    const document = data.documents[0]
    if (!document?.content?.trim()) return undefined
    return {
      url,
      finalUrl: document.url || url,
      title: document.title ?? undefined,
      content: document.content,
      sourceType: 'page',
    }
  }
  search.close = async () => {
    await client?.close()
  }
  return search
}
