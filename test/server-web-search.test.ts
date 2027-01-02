import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { it } from 'node:test'
import type { RuntimeConfig } from 'nuxt/schema'

import { createServerWebSearch } from '../server/utils/server-runtime.ts'
import { getApiKeyPool } from '../server/utils/api-key-pool.ts'

function config(apiKey?: string, provider = 'youcom') {
  return {
    public: { webSearchProvider: provider },
    webSearchApiKey: apiKey,
  } as RuntimeConfig
}

async function withIsolatedKeyPool(provider: string, rawKeys: string, run: () => Promise<void>) {
  const previousCwd = process.cwd()
  const cacheRoot = mkdtempSync(path.join(tmpdir(), `${provider}-keypool-test-`))
  process.chdir(cacheRoot)
  try {
    await run()
  } finally {
    try {
      await getApiKeyPool(provider, rawKeys).flush()
    } finally {
      process.chdir(previousCwd)
      rmSync(cacheRoot, { recursive: true, force: true })
    }
  }
}

it('uses keyless You.com search without creating a key pool when no key is configured', async () => {
  const previous = globalThis.fetch
  const requests: URL[] = []
  globalThis.fetch = async (input, init) => {
    requests.push(new URL(String(input)))
    assert.equal(new Headers(init?.headers).has('X-API-Key'), false)
    return Response.json({
      results: { web: [{ url: 'https://example.com', description: 'Result' }] },
    })
  }
  try {
    for (const key of [undefined, '', '   ']) {
      const results = await createServerWebSearch(config(key))('Nuxt', {})
      assert.equal(results[0]?.content, 'Result')
    }
    assert.equal(requests.length, 3)
    assert.ok(
      requests.every(
        (url) => url.origin === 'https://api.you.com' && url.pathname === '/v1/agents/search',
      ),
    )
  } finally {
    globalThis.fetch = previous
  }
})

it('rotates configured You.com keys and does not silently switch to keyless when all are disabled', async (t) => {
  const rawKeys = 'test-key-one, test-key-two'
  const keys: (string | null)[] = []
  let fail = false
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    assert.equal(new URL(String(input)).hostname, 'ydc-index.io')
    keys.push(new Headers(init?.headers).get('X-API-Key'))
    return fail ? new Response('', { status: 401 }) : Response.json({ results: { web: [] } })
  })
  await withIsolatedKeyPool('youcom', rawKeys, async () => {
    const search = createServerWebSearch(config(rawKeys))
    await search('Nuxt', {})
    await search('Nuxt', {})
    assert.deepEqual(keys, ['test-key-one', 'test-key-two'])
    fail = true
    // Single-pass failover hits both keys per call, so 5 calls exhaust both keys' error budgets.
    for (let index = 0; index < 5; index++) {
      await assert.rejects(() => search('Nuxt', {}), /HTTP 401/)
    }
    const requestCount = keys.length
    assert.equal(requestCount, 12)
    await assert.rejects(() => search('Nuxt', {}), /No active You.com API keys available/)
    assert.equal(keys.length, requestCount)
  })
})

it('rotates configured Serply keys and stops once every key is disabled', async (t) => {
  const rawKeys = 'test-key-one, test-key-two'
  const keys: (string | null)[] = []
  let fail = false
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    assert.equal(new URL(String(input)).hostname, 'api.serply.io')
    keys.push(new Headers(init?.headers).get('X-Api-Key'))
    return fail
      ? Response.json({ detail: 'Invalid API key' }, { status: 401 })
      : Response.json({ results: [] })
  })
  await withIsolatedKeyPool('serply', rawKeys, async () => {
    const search = createServerWebSearch(config(rawKeys, 'serply'))
    await search('Nuxt', {})
    await search('Nuxt', {})
    assert.deepEqual(keys, ['test-key-one', 'test-key-two'])
    fail = true
    for (let index = 0; index < 5; index++) {
      await assert.rejects(() => search('Nuxt', {}), /Invalid API key/)
    }
    const requestCount = keys.length
    assert.equal(requestCount, 12)
    await assert.rejects(() => search('Nuxt', {}), /No active Serply API keys available/)
    assert.equal(keys.length, requestCount)
  })
})

it('uses keyless Keenable search and source reading without a key pool when no key is configured', async () => {
  const previous = globalThis.fetch
  const requests: { url: URL; headers: Headers }[] = []
  globalThis.fetch = async (input, init) => {
    requests.push({ url: new URL(String(input)), headers: new Headers(init?.headers) })
    return requests.at(-1)!.url.pathname.startsWith('/v1/fetch')
      ? Response.json({ results: [{ url: 'https://8.8.8.8/', content: 'Page body' }] })
      : Response.json({ results: [{ url: 'https://example.com', snippet: 'Result' }] })
  }
  try {
    for (const key of [undefined, '', '   ']) {
      const search = createServerWebSearch(config(key, 'keenable'))
      const results = await search('Nuxt', {})
      assert.equal(results[0]?.content, 'Result')
      const page = await search.readSource!('https://8.8.8.8/', {})
      assert.equal(page?.content, 'Page body')
    }
    assert.equal(requests.length, 6)
    assert.ok(
      requests.every(
        ({ url, headers }) =>
          url.origin === 'https://api.keenable.ai' &&
          url.pathname.endsWith('/public') &&
          !headers.has('X-API-Key') &&
          headers.get('X-Keenable-Title') === 'deepfolio',
      ),
    )
  } finally {
    globalThis.fetch = previous
  }
})

it('blocks non-public read targets before calling the provider and rejects non-public final URLs', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ results: [{ url: 'https://192.168.1.1/', content: 'Must be discarded' }] }),
  )
  const read = createServerWebSearch(config(undefined, 'keenable')).readSource!
  for (const ip of ['127.0.0.1', '10.0.0.1']) {
    await assert.rejects(read(`https://${ip}/`, {}), { name: 'SsrfBlockedError' })
  }
  assert.equal(upstream.mock.callCount(), 0)
  await assert.rejects(read('https://8.8.8.8/', {}), { name: 'SsrfBlockedError' })
  assert.equal(upstream.mock.callCount(), 1)
})

it('rotates configured Keenable keys and does not silently switch to keyless when all are disabled', async (t) => {
  const rawKeys = 'test-key-one, test-key-two'
  const keys: (string | null)[] = []
  let fail = false
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    assert.equal(new URL(String(input)).href, 'https://api.keenable.ai/v1/search')
    keys.push(new Headers(init?.headers).get('X-API-Key'))
    return fail
      ? Response.json({ message: 'Malformed API key' }, { status: 401 })
      : Response.json({ results: [] })
  })
  await withIsolatedKeyPool('keenable', rawKeys, async () => {
    const search = createServerWebSearch(config(rawKeys, 'keenable'))
    await search('Nuxt', {})
    await search('Nuxt', {})
    assert.deepEqual(keys, ['test-key-one', 'test-key-two'])
    fail = true
    for (let index = 0; index < 5; index++) {
      await assert.rejects(() => search('Nuxt', {}), /HTTP 401/)
    }
    const requestCount = keys.length
    assert.equal(requestCount, 12)
    await assert.rejects(() => search('Nuxt', {}), /No active Keenable API keys available/)
    assert.equal(keys.length, requestCount)
  })
})

it('requires a configured Exa key for search and source reading', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch')
  const search = createServerWebSearch(config(undefined, 'exa'))
  await assert.rejects(search('query', {}), /NUXT_WEB_SEARCH_API_KEY environment variable not set/)
  await assert.rejects(
    search.readSource!('https://8.8.8.8/', {}),
    /NUXT_WEB_SEARCH_API_KEY environment variable not set/,
  )
  assert.equal(upstream.mock.callCount(), 0)
})

it('shares Exa key rotation across both endpoints and cools keys only for HTTP 401, 402 and 403', async (t) => {
  const rawKeys = 'test-key-one, test-key-two'
  const url = 'https://8.8.8.8/'
  const requests: { path: string; key: string | null }[] = []
  let failure: number | Error | undefined
  let pageError = false
  let finalUrl = url
  const upstream = t.mock.method(globalThis, 'fetch', async (input, init) => {
    const endpoint = new URL(String(input))
    assert.equal(endpoint.origin, 'https://api.exa.ai')
    requests.push({ path: endpoint.pathname, key: new Headers(init?.headers).get('x-api-key') })
    if (failure instanceof Error) throw failure
    if (failure) return new Response(null, { status: failure })
    if (endpoint.pathname === '/search') return Response.json({ results: [] })
    if (pageError) {
      return Response.json({ statuses: [{ status: 'error', error: { httpStatusCode: 403 } }] })
    }
    return Response.json({ results: [{ url: finalUrl, text: 'Page' }] })
  })

  await withIsolatedKeyPool('exa', rawKeys, async () => {
    const search = createServerWebSearch({
      ...config(rawKeys, 'exa'),
      webSearchApiBase: 'https://ignored.example',
    })
    const runSearch = () => search('query', {})
    const runRead = () => search.readSource!(url, {})
    await runSearch()
    assert.equal((await runRead())?.content, 'Page')
    assert.deepEqual(requests, [
      { path: '/search', key: 'test-key-one' },
      { path: '/contents', key: 'test-key-two' },
    ])

    for (const error of [
      400,
      429,
      503,
      new TypeError('offline'),
      new DOMException('timeout', 'TimeoutError'),
      new DOMException('aborted', 'AbortError'),
    ]) {
      failure = error
      const expected = typeof error === 'number' ? { status: error } : { name: error.name }
      for (let attempt = 0; attempt < 5; attempt++) {
        await assert.rejects(runSearch, expected)
        await assert.rejects(runRead, expected)
      }
    }
    failure = undefined
    pageError = true
    for (let attempt = 0; attempt < 10; attempt++) assert.equal(await runRead(), undefined)
    pageError = false
    await runSearch()
    assert.equal((await runRead())?.content, 'Page')

    const beforeGuard = upstream.mock.callCount()
    await assert.rejects(search.readSource!('https://127.0.0.1/', {}), { name: 'SsrfBlockedError' })
    assert.equal(upstream.mock.callCount(), beforeGuard)
    finalUrl = 'https://192.168.1.1/'
    await assert.rejects(runRead, { name: 'SsrfBlockedError' })
    assert.equal(upstream.mock.callCount(), beforeGuard + 1)

    for (const status of [401, 402]) {
      failure = status
      await assert.rejects(runSearch, { status })
      await assert.rejects(runRead, { status })
    }
    failure = 403
    await assert.rejects(runSearch, { status: 403 })
    const afterCooldown = upstream.mock.callCount()
    await assert.rejects(runSearch, /No active Exa API keys available/)
    await assert.rejects(runRead, /No active Exa API keys available/)
    assert.equal(upstream.mock.callCount(), afterCooldown)
  })
})

it('shares TinyFish key rotation across search and page reading and cools keys only on 401 and 402', async (t) => {
  const rawKeys = 'tf-key-one, tf-key-two'
  const url = 'https://8.8.8.8/'
  const requests: { host: string; key: string | null }[] = []
  let failure: number | undefined
  let finalUrl = url
  const upstream = t.mock.method(globalThis, 'fetch', async (input, init) => {
    const endpoint = new URL(String(input))
    requests.push({ host: endpoint.host, key: new Headers(init?.headers).get('x-api-key') })
    if (failure) return Response.json({ error: { message: 'denied' } }, { status: failure })
    if (endpoint.host === 'api.search.tinyfish.ai')
      return Response.json({ results: [{ url, snippet: 'Hit' }] })
    return Response.json({ results: [{ url, final_url: finalUrl, text: 'Page' }], errors: [] })
  })

  await withIsolatedKeyPool('tinyfish', rawKeys, async () => {
    const search = createServerWebSearch(config(rawKeys, 'tinyfish'))
    assert.equal((await search('query', {}))[0]?.content, 'Hit')
    assert.equal((await search.readSource!(url, {}))?.content, 'Page')
    assert.deepEqual(requests, [
      { host: 'api.search.tinyfish.ai', key: 'tf-key-one' },
      { host: 'api.fetch.tinyfish.ai', key: 'tf-key-two' },
    ])

    const beforeGuard = upstream.mock.callCount()
    await assert.rejects(search.readSource!('https://127.0.0.1/', {}), { name: 'SsrfBlockedError' })
    assert.equal(upstream.mock.callCount(), beforeGuard)
    finalUrl = 'https://192.168.1.1/'
    await assert.rejects(search.readSource!(url, {}), { name: 'SsrfBlockedError' })
    assert.equal(upstream.mock.callCount(), beforeGuard + 1)
    finalUrl = url

    for (const status of [400, 403, 429, 503]) {
      failure = status
      for (let attempt = 0; attempt < 5; attempt++) {
        await assert.rejects(search('query', {}), { status })
        await assert.rejects(search.readSource!(url, {}), { status })
      }
    }
    for (const status of [401, 402]) {
      failure = status
      await assert.rejects(search('query', {}), { status })
      await assert.rejects(search.readSource!(url, {}), { status })
    }
    failure = 401
    await assert.rejects(search('query', {}), { status: 401 })
    const afterCooldown = upstream.mock.callCount()
    await assert.rejects(search('query', {}), /No active TinyFish API keys available/)
    await assert.rejects(search.readSource!(url, {}), /No active TinyFish API keys available/)
    assert.equal(upstream.mock.callCount(), afterCooldown)
  })
})

it('moves to the next Automatio key on a rejected key, not on other errors', async (t) => {
  const rawKeys = 'test-key-one, test-key-two'
  const keys: (string | null)[] = []
  let status = 401
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    assert.equal(new URL(String(input)).hostname, 'automatio.ai')
    keys.push(new Headers(init?.headers).get('Authorization'))
    return keys.length === 1
      ? Response.json({ error: 'Refused' }, { status })
      : Response.json({ success: true, data: { results: [] } })
  })
  await withIsolatedKeyPool('automatio', rawKeys, async () => {
    const search = createServerWebSearch(config(rawKeys, 'automatio'))
    assert.deepEqual(await search('Nuxt', {}), [])
    assert.deepEqual(keys, ['Bearer test-key-one', 'Bearer test-key-two'])

    keys.length = 0
    status = 503
    await assert.rejects(() => search('Nuxt', {}), /Automatio Error: Refused/)
    assert.equal(keys.length, 1)
  })
})

it('rotates configured upAPI keys, ignores non-key errors, and cools down only auth/billing/quota failures', async (t) => {
  const rawKeys = 'test-key-one, test-key-two'
  const keys: (string | null)[] = []
  let reply = () => Response.json({ results: [] })
  const fetchMock = t.mock.method(globalThis, 'fetch', async (input, init) => {
    assert.equal(new URL(String(input)).hostname, 'api.upapi.io')
    keys.push(new Headers(init?.headers).get('X-Api-Key'))
    return reply()
  })
  await withIsolatedKeyPool('upapi', rawKeys, async () => {
    const search = createServerWebSearch(config(rawKeys, 'upapi'))
    await search('Nuxt', {})
    await search('Nuxt', {})
    assert.deepEqual(keys, ['test-key-one', 'test-key-two'])

    for (const [status, body] of [
      [400, { error: { code: 'INVALID_INPUT', message: 'Bad query' } }],
      [429, { error: { code: 'RATE_LIMITED', message: 'Too fast' } }],
      [429, { error: { message: 'Throttled' } }],
      [503, { error: { message: 'Busy' } }],
    ] as const) {
      reply = () => Response.json(body, { status })
      for (let index = 0; index < 12; index++) {
        await assert.rejects(() => search('Nuxt', {}), /upAPI Error:/)
      }
    }

    const keyFailures = [
      [401, { error: { code: 'UNAUTHORIZED', message: 'Invalid API key' } }],
      [402, { error: { code: 'PAYMENT_REQUIRED', message: 'Billing required' } }],
      [403, { error: { code: 'FORBIDDEN', message: 'Forbidden' } }],
      [429, { error: { code: 'QUOTA_EXCEEDED', message: 'Quota exceeded' } }],
    ] as const
    for (let index = 0; index < 5; index++) {
      const [status, body] = keyFailures[index % keyFailures.length]!
      reply = () => Response.json(body, { status })
      await assert.rejects(() => search('Nuxt', {}), /upAPI Error:/)
    }

    const requestCount = fetchMock.mock.callCount()
    await assert.rejects(() => search('Nuxt', {}), /No active upAPI API keys available/)
    assert.equal(fetchMock.mock.callCount(), requestCount)
  })
})

it('rotates SearchApi keys, cools them only for HTTP 401 and 403, and resolves redirects only when enabled', async (t) => {
  const rawKeys = 'test-key-one, test-key-two'
  const keys: (string | null)[] = []
  let response = () =>
    Response.json({
      organic_results: [
        { link: 'https://www.google.com/goto?url=x', link_token: 't', snippet: 'Result' },
      ],
    })
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(String(input))
    assert.equal(url.origin + url.pathname, 'https://www.searchapi.io/api/v1/search')
    if (url.searchParams.get('engine') === 'google_resolve')
      return Response.json({ results: [{ id: '0', link: 'https://nuxt.com/docs' }] })
    keys.push(new Headers(init?.headers).get('Authorization'))
    return response()
  })
  await withIsolatedKeyPool('searchapi', rawKeys, async () => {
    const search = createServerWebSearch(config(rawKeys, 'searchapi'))
    const [result] = await search('Nuxt', {})
    assert.equal(result?.url, 'https://www.google.com/goto?url=x')
    await search('Nuxt', {})
    assert.deepEqual(keys, ['Bearer test-key-one', 'Bearer test-key-two'])
    // Compared case-insensitively, whether Nuxt keeps the string or parses a boolean.
    for (const [value, link] of [
      [true, 'https://nuxt.com/docs'],
      [' True ', 'https://nuxt.com/docs'],
      [false, 'https://www.google.com/goto?url=x'],
      ['no', 'https://www.google.com/goto?url=x'],
    ] as const) {
      const configured = createServerWebSearch({
        ...config(rawKeys, 'searchapi'),
        searchApiResolveLinks: value,
      } as RuntimeConfig)
      assert.equal((await configured('Nuxt', {}))[0]?.url, link, `value ${value}`)
    }
    response = () => Response.json({ error: 'Unsupported parameter.' })
    for (let index = 0; index < 10; index++) {
      await assert.rejects(() => search('Nuxt', {}), /Unsupported parameter/)
    }
    for (const status of [400, 429, 503]) {
      response = () => Response.json({ error: `Status ${status}` }, { status })
      for (let index = 0; index < 10; index++) {
        await assert.rejects(() => search('Nuxt', {}), new RegExp(`Status ${status}`))
      }
    }
    for (const status of [401, 403, 401, 403, 401]) {
      response = () => Response.json({ error: 'Invalid API key.' }, { status })
      await assert.rejects(() => search('Nuxt', {}), /Invalid API key/)
    }
    const requestCount = keys.length
    await assert.rejects(() => search('Nuxt', {}), /No active SearchApi API keys available/)
    assert.equal(keys.length, requestCount)
  })
})

it('does not cool down legacy pooled provider keys on 400/404/422/429 bursts, only on auth/billing/quota errors', async (t) => {
  const rawKeys = 'legacy-key-one, legacy-key-two'
  let reply = () => Response.json({ results: [] })
  t.mock.method(globalThis, 'fetch', async () => reply())

  await withIsolatedKeyPool('youcom', rawKeys, async () => {
    const search = createServerWebSearch(config(rawKeys, 'youcom'))
    for (const [status, message] of [
      [400, 'Bad request'],
      [404, 'Not found'],
      [422, 'Unprocessable'],
      [429, 'Too many requests'],
    ] as const) {
      reply = () => Response.json({ error: { message } }, { status })
      for (let i = 0; i < 6; i++) {
        await assert.rejects(() => search('Nuxt', {}), /HTTP/)
      }
    }
    reply = () => Response.json({ results: { web: [] } })
    assert.deepEqual(await search('Nuxt', {}), [])

    reply = () => Response.json({ error: { message: 'Quota exceeded' } }, { status: 429 })
    for (let i = 0; i < 5; i++) {
      await assert.rejects(() => search('Nuxt', {}), /Quota exceeded/)
    }
    await assert.rejects(() => search('Nuxt', {}), /No active You.com API keys available/)
  })

  await withIsolatedKeyPool('google-pse', 'pse-key-one, pse-key-two', async () => {
    const search = createServerWebSearch({
      public: { webSearchProvider: 'google-pse', googlePseId: 'cx-1' },
      webSearchApiKey: 'pse-key-one, pse-key-two',
    } as RuntimeConfig)
    for (const [status, message] of [
      [400, 'Invalid value'],
      [404, 'Not found'],
      [422, 'Unprocessable'],
      [429, 'Rate limit exceeded'],
    ] as const) {
      reply = () => Response.json({ error: { message } }, { status })
      for (let i = 0; i < 6; i++) {
        await assert.rejects(() => search('Nuxt', {}), /Google PSE Error:/)
      }
    }
    reply = () => Response.json({ items: [] })
    assert.deepEqual(await search('Nuxt', {}), [])
    await getApiKeyPool('google-pse', 'pse-key-one, pse-key-two').flush()
  })
})
