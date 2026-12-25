import { AsyncLocalStorage } from 'node:async_hooks'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { CallToolResultSchema, McpError } from '@modelcontextprotocol/sdk/types.js'
import project from '../../public/version.json' with { type: 'json' }
import { abortable, throwIfAborted } from '~~/shared/utils/abort'

const defaultTimeoutMs = 60_000
const defaultMaxResponseBytes = 2 * 1024 * 1024

export type StreamableMcpClientConfig = {
  /** Provider label used in every error message, e.g. `Parallel Search MCP`. */
  label: string
  endpoint: URL
  /** Extra request headers; the project User-Agent is always sent. */
  headers?: Record<string, string>
  fetch?: typeof fetch
  timeoutMs?: number
  maxResponseBytes?: number
}

export type StreamableMcpClient = {
  /** Calls one tool and returns its raw result; see `readToolResult`. */
  call(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>
  close(): Promise<void>
}

/**
 * Returns the tool's structured payload, or its JSON text content.
 * Tool errors throw a fixed message: upstream text may carry backend diagnostics
 * or echoed credentials that must not reach error strings or logs.
 */
export function readToolResult(value: unknown, label: string): unknown {
  const result = CallToolResultSchema.parse(value)
  if (result.isError) throw new Error(`${label} returned a tool error.`)
  const text = result.content.find((item) => item.type === 'text')
  if (result.structuredContent !== undefined) return result.structuredContent
  if (text?.type !== 'text') return undefined
  try {
    return JSON.parse(text.text)
  } catch {
    throw new Error(`${label} returned invalid JSON.`)
  }
}

/**
 * One lazily opened Streamable HTTP MCP connection shared by the calls of one research
 * operation. Responses are capped, redirects refused, and only transport/session
 * failures drop the connection; the next call reconnects.
 */
export function createStreamableMcpClient(config: StreamableMcpClientConfig): StreamableMcpClient {
  const { label } = config
  const timeoutMs = config.timeoutMs ?? defaultTimeoutMs
  const maxResponseBytes = config.maxResponseBytes ?? defaultMaxResponseBytes
  const maxResponseMiB = maxResponseBytes / (1024 * 1024)
  const callSignals = new AsyncLocalStorage<AbortSignal>()
  // Identify aggregate project usage; never add user or installation identifiers.
  const headers = { 'User-Agent': `deepfolio/${project.version}`, ...config.headers }

  type Connection = {
    client: Client
    transport: StreamableHTTPClientTransport
    abort: AbortController
    ready: Promise<void>
  }
  let connection: Connection | undefined
  let closed = false

  async function closeConnection(current: Connection) {
    current.abort.abort(new Error(`${label} connection closed.`))
    try {
      await current.transport.terminateSession()
    } catch {
      // Cleanup must not hide the research result or original error.
    }
    await current.client.close().catch(() => {})
  }

  function connect(): Connection {
    if (connection) return connection
    const abort = new AbortController()
    const doFetch = config.fetch ?? fetch
    const boundedFetch: typeof fetch = async (input, init) => {
      const requestSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
      const callSignal = callSignals.getStore()
      const response = await doFetch(input, {
        ...init,
        redirect: 'error',
        signal:
          init?.method === 'DELETE'
            ? AbortSignal.timeout(1_000)
            : AbortSignal.any([
                abort.signal,
                ...(requestSignal ? [requestSignal] : []),
                ...(callSignal ? [callSignal] : []),
              ]),
      })
      if (!response.body) return response
      let bytes = 0
      const body = response.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            bytes += chunk.byteLength
            if (bytes > maxResponseBytes) {
              controller.error(new Error(`${label} response exceeded ${maxResponseMiB} MiB.`))
            } else controller.enqueue(chunk)
          },
        }),
      )
      return new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      })
    }
    const transport = new StreamableHTTPClientTransport(config.endpoint, {
      fetch: boundedFetch,
      requestInit: { headers, redirect: 'error' },
    })
    const client = new Client({ name: 'deepfolio', version: project.version })
    // Unmatched protocol errors must fail active calls instead of waiting for timeout.
    client.onerror = (error) => {
      if (!callSignals.getStore()?.aborted) abort.abort(error)
    }
    const current: Connection = { client, transport, abort, ready: Promise.resolve() }
    connection = current
    current.ready = abortable(
      client.connect(transport),
      AbortSignal.any([abort.signal, AbortSignal.timeout(timeoutMs)]),
    ).catch(async (error) => {
      if (connection === current) connection = undefined
      await closeConnection(current)
      throw error
    })
    return current
  }

  async function call(name: string, args: Record<string, unknown>, callerSignal?: AbortSignal) {
    throwIfAborted(callerSignal)
    if (closed) throw new Error(`${label} research operation is closed.`)
    const current = connect()
    const timeout = AbortSignal.timeout(timeoutMs)
    const signal = AbortSignal.any([
      timeout,
      current.abort.signal,
      ...(callerSignal ? [callerSignal] : []),
    ])
    try {
      await abortable(current.ready, signal)
      return await callSignals.run(signal, () =>
        current.client.callTool({ name, arguments: args }, undefined, {
          signal,
          timeout: timeoutMs,
        }),
      )
    } catch (error) {
      if (signal.aborted) error = signal.reason
      // Only transport/session failures poison the shared connection. A canceled or
      // timed-out call, or a JSON-RPC error for this request, must not interrupt
      // other calls; service/session failures are retried by the next tool call.
      const callOnly = callerSignal?.aborted || timeout.aborted || error instanceof McpError
      if (!callOnly && connection === current) {
        connection = undefined
        await closeConnection(current)
      }
      if (error instanceof StreamableHTTPError && error.code) {
        throw Object.assign(
          new Error(`${label} HTTP ${error.code}: ${error.message}`, { cause: error }),
          { status: error.code },
        )
      }
      throw error
    }
  }

  return {
    call,
    async close() {
      closed = true
      const current = connection
      connection = undefined
      if (current) await closeConnection(current)
    },
  }
}
