import { APICallError, type LanguageModelMiddleware } from 'ai'
import { getRateLimitDelayMs, sleepAbortable } from '~~/lib/core/rate-limit'
import { throwIfAborted } from '~~/shared/utils/abort'

const MAX_RETRIES = 2
const BASE_DELAY_MS = 2_000
const MAX_RETRY_AFTER_MS = 120_000

function rateLimitDelay(error: APICallError, attempt: number, now: () => number) {
  const headers = new Headers(error.responseHeaders)
  const retryAfter = headers.get('retry-after')
  const retryAfterMs = headers.get('retry-after-ms')?.trim() ?? ''
  if (retryAfter === null && /^\d+(?:\.\d+)?$/.test(retryAfterMs)) {
    return Math.ceil(Number(retryAfterMs))
  }

  return getRateLimitDelayMs({ response: { headers: { 'retry-after': retryAfter } } }, attempt, {
    baseDelayMs: BASE_DELAY_MS,
    maxHeaderDelayMs: Number.POSITIVE_INFINITY,
    now,
  })
}

function preventSdkRetry(error: APICallError) {
  return new APICallError({
    ...error,
    message: error.message,
    cause: error.cause,
    isRetryable: false,
  })
}

/** Retry model calls before consuming a stream, with one retry budget across HTTP failures. */
export function createModelRetryMiddleware({
  now = Date.now,
  sleep = sleepAbortable,
}: { now?: () => number; sleep?: typeof sleepAbortable } = {}): LanguageModelMiddleware {
  async function retry<T>(call: () => PromiseLike<T>, signal?: AbortSignal): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      throwIfAborted(signal)
      try {
        return await call()
      } catch (error) {
        throwIfAborted(signal)
        if (!APICallError.isInstance(error) || !error.isRetryable) throw error
        if (attempt >= MAX_RETRIES) throw preventSdkRetry(error)

        const delay =
          error.statusCode === 429
            ? rateLimitDelay(error, attempt, now)
            : BASE_DELAY_MS * 2 ** attempt
        // Fail fast instead of sleeping for excessive Retry-After durations.
        if (delay > MAX_RETRY_AFTER_MS) throw preventSdkRetry(error)
        await sleep(delay, signal)
      }
    }
  }

  return {
    specificationVersion: 'v3',
    wrapGenerate: ({ doGenerate, params }) => retry(doGenerate, params.abortSignal),
    wrapStream: ({ doStream, params }) => retry(doStream, params.abortSignal),
  }
}
