import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import { describe, it } from 'node:test'
import type { RuntimeConfig } from 'nuxt/schema'
import {
  createServerClaudeMemClient,
  getServerClaudeMemMcpPresets,
  recallServerClaudeMemContext,
} from '../server/utils/server-runtime.ts'
import {
  CLAUDE_MEM_MAX_RESPONSE_BYTES,
  CLAUDE_MEM_USER_AGENT,
  createClaudeMemClient,
  deriveClaudeMemProject,
  filterByClaudeMemProject,
  getClaudeMemMcpPresets,
  redactClaudeMemSecrets,
  stripPrivateTags,
  validateClaudeMemProject,
  validateClaudeMemWorkerUrl,
} from '../lib/core/claude-mem.ts'

interface RecordedRequest {
  method: string
  url: string
  headers: IncomingHttpHeaders
  body: string
}

async function startMockWorker() {
  const requests: RecordedRequest[] = []
  let handler: (
    req: RecordedRequest,
    res: import('node:http').ServerResponse,
  ) => void | Promise<void> = (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true }))
  }

  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) {
      body += chunk
    }
    const recorded: RecordedRequest = {
      method: req.method ?? 'GET',
      url: req.url ?? '/',
      headers: req.headers,
      body,
    }
    requests.push(recorded)
    await handler(recorded, res)
  })

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address() as { port: number }
  const baseUrl = `http://127.0.0.1:${address.port}`

  return {
    baseUrl,
    requests,
    setHandler(next: typeof handler) {
      handler = next
    },
    async close() {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

describe('deepfolio claude-mem integration', () => {
  it('is disabled by default and makes zero network calls until opted in', async () => {
    let called = false
    const client = createClaudeMemClient({
      project: 'demo-proj',
      fetch: (async () => {
        called = true
        throw new Error('should not fetch')
      }) as typeof fetch,
    })

    assert.equal(client.isEnabled(), false)
    const health = await client.health()
    const search = await client.search({ query: 'research' })
    const semantic = await client.semanticSearch({ query: 'deep research' })
    const timeline = await client.timeline({ anchor: 1 })
    const batch = await client.getObservationsBatch({ ids: [1] })
    const saved = await client.saveMemory({ text: 'note', allowSave: true })

    for (const res of [health, search, semantic, timeline, batch, saved]) {
      assert.equal(res.ok, false)
      assert.equal(res.disabled, true)
    }
    assert.equal(called, false)
  })

  it('exposes pinned stdio and hosted MCP presets without UTM or static keys', () => {
    const presets = getClaudeMemMcpPresets()
    assert.equal(presets.stdio.command, 'npx')
    assert.deepEqual(presets.stdio.args, ['-y', 'claude-mem@17.18.1', 'mcp'])
    assert.equal(presets.stdio.requiresApiKey, false)
    assert.equal(presets.hosted.url, 'https://cmem.ai/api/mcp')
    assert.equal(presets.hosted.oauthRegisterUrl, 'https://cmem.ai/oauth/register')
    assert.equal(presets.hosted.requiresStaticApiKey, false)
    assert.equal(JSON.stringify(presets).includes('utm_'), false)
  })

  it('enforces loopback-only default URL validation and HTTPS for opted-in remote hosts', () => {
    for (const valid of [
      'http://127.0.0.1:37777',
      'http://localhost:37777',
      'http://[::1]:37777',
      'http://[::ffff:127.0.0.1]:37777',
    ]) {
      assert.ok(validateClaudeMemWorkerUrl(valid))
    }

    for (const invalid of [
      '',
      'ftp://127.0.0.1:37777',
      'http://user:pass@127.0.0.1:37777',
      'http://127.0.0.1:37777\r\nX-Injected: 1',
      'http://example.com:37777',
      'https://example.com:37777',
      'http://169.254.169.254',
      'http://0.0.0.0:37777',
    ]) {
      assert.throws(() => validateClaudeMemWorkerUrl(invalid))
    }

    assert.throws(() =>
      validateClaudeMemWorkerUrl('http://memory.example.com', { allowRemote: true }),
    )
    assert.equal(
      validateClaudeMemWorkerUrl('https://memory.example.com', { allowRemote: true }).origin,
      'https://memory.example.com',
    )
  })

  it('derives deterministic project names and locks/filters projects fail-closed', () => {
    const workspace = '/tmp/my-research-repo/'
    const expectedHash = createHash('sha256')
      .update('/tmp/my-research-repo')
      .digest('hex')
      .slice(0, 8)
    assert.equal(deriveClaudeMemProject(workspace), `my-research-repo-${expectedHash}`)

    for (const bad of ['', '   ', 'proj\n', 'proj\r', null, undefined, 123]) {
      assert.throws(() => validateClaudeMemProject(bad))
    }

    assert.throws(() => validateClaudeMemProject('other-proj', 'locked-proj'))
    assert.equal(validateClaudeMemProject('locked-proj', 'locked-proj'), 'locked-proj')

    const filtered = filterByClaudeMemProject(
      [
        { id: 1, project: 'alpha' },
        { id: 2, project: 'beta' },
        { id: 3, project: null },
        { id: 4 },
        'bad',
      ],
      'alpha',
    )
    assert.deepEqual(filtered, [{ id: 1, project: 'alpha' }])
  })

  it('scrubs <private> tags in linear time and handles 5,000 malformed tokens in <10ms', () => {
    assert.equal(stripPrivateTags('a <PRIVATE>secret</private> b').text, 'a  b')
    assert.equal(
      stripPrivateTags('a <private attr="1>2" data=\'x<y\'>secret</private> b').text,
      'a  b',
    )
    assert.equal(
      stripPrivateTags('a <private>secret</private attr=">" data=\'x>y\'> b').text,
      'a  b',
    )
    assert.equal(
      stripPrivateTags('a <private>outer <private>inner</private> tail</private> b').text,
      'a  b',
    )
    assert.equal(stripPrivateTags('a </private> b').text, 'a  b')
    assert.equal(stripPrivateTags('a <private>unclosed').text, 'a ')
    assert.equal(stripPrivateTags('a <private attr="unclosed').text, 'a ')
    assert.equal(stripPrivateTags('<privacy>keep</privacy>').text, '<privacy>keep</privacy>')

    const exhausted = stripPrivateTags('a <private>b</private>', { maxSteps: 2 })
    assert.equal(exhausted.ok, false)
    assert.equal(exhausted.text, '')

    const adversarial = '<private '.repeat(5000) + 'secret'
    const start = performance.now()
    const res = stripPrivateTags(adversarial)
    const elapsedMs = performance.now() - start
    assert.equal(res.ok, true)
    assert.equal(res.text.includes('secret'), false)
    assert.ok(elapsedMs < 10, `expected <10ms, got ${elapsedMs.toFixed(2)}ms`)
  })

  it('redacts Bearer, provider keys, and PEM blocks with non-alphanumeric boundaries', () => {
    const raw = [
      'bearer my.jwt-token_123',
      'sk-proj-secret123456',
      'ghp_abcdefgh12345678',
      'github_pat_1234567890abcdef',
      'AIzaSyDummyKey123456',
      'AKIAIOSFODNN7EXAMPLE',
      'xoxb-123456-abcdef',
      'myAIzaNotAKey1234567890',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----',
    ].join('\n')

    const redacted = redactClaudeMemSecrets(raw)
    assert.equal(redacted.includes('my.jwt-token_123'), false)
    assert.equal(redacted.includes('sk-proj-secret123456'), false)
    assert.equal(redacted.includes('ghp_abcdefgh12345678'), false)
    assert.equal(redacted.includes('github_pat_1234567890abcdef'), false)
    assert.equal(redacted.includes('AIzaSyDummyKey123456'), false)
    assert.equal(redacted.includes('AKIAIOSFODNN7EXAMPLE'), false)
    assert.equal(redacted.includes('xoxb-123456-abcdef'), false)
    assert.equal(redacted.includes('MIIEowIBAAKCAQEA'), false)
    assert.equal(redacted.includes('myAIzaNotAKey1234567890'), true)
  })

  it('calls GET /api/health without auth headers or browser origin/referer headers', async () => {
    const mock = await startMockWorker()
    try {
      mock.setHandler((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ status: 'ok', version: '17.18.1' }))
      })
      const client = createClaudeMemClient({
        enabled: true,
        baseUrl: mock.baseUrl,
        token: 'secret-worker-token',
        project: 'deepfolio-test',
      })
      const prevHttpProxy = process.env.HTTP_PROXY
      const prevHttpsProxy = process.env.HTTPS_PROXY
      process.env.HTTP_PROXY = 'http://127.0.0.1:1'
      process.env.HTTPS_PROXY = 'http://127.0.0.1:1'
      try {
        const res = await client.health()
        assert.equal(res.ok, true)
        assert.equal(res.data?.status, 'ok')
      } finally {
        if (prevHttpProxy === undefined) delete process.env.HTTP_PROXY
        else process.env.HTTP_PROXY = prevHttpProxy
        if (prevHttpsProxy === undefined) delete process.env.HTTPS_PROXY
        else process.env.HTTPS_PROXY = prevHttpsProxy
      }

      const req = mock.requests.at(-1)!
      assert.equal(req.method, 'GET')
      assert.equal(req.url, '/api/health')
      assert.equal(req.headers['user-agent'], CLAUDE_MEM_USER_AGENT)
      assert.equal(req.headers['x-claude-mem-token'], undefined)
      assert.equal(req.headers.authorization, undefined)
      assert.equal(req.headers.origin, undefined)
      assert.equal(req.headers.referer, undefined)
      assert.equal(req.headers['sec-fetch-mode'], undefined)
    } finally {
      await mock.close()
    }
  })

  it('maps search params, counts multi-bucket results, and isolates projects', async () => {
    const mock = await startMockWorker()
    try {
      mock.setHandler((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            observations: [
              { id: 1, project: 'p1', title: 'Keep' },
              { id: 2, project: 'other', title: 'Drop' },
            ],
            sessions: [{ id: 10, project: 'p1' }, { id: 11 }],
            prompts: [{ id: 20, project: 'p1' }],
          }),
        )
      })
      const client = createClaudeMemClient({
        enabled: true,
        baseUrl: mock.baseUrl,
        token: 'tok-123',
        project: 'p1',
      })
      const res = await client.search({
        query: 'citation',
        obsType: 'decision',
        resultType: 'observations',
        limit: 5,
        offset: 2,
      })

      assert.equal(res.ok, true)
      assert.equal(res.data?.observations.length, 1)
      assert.equal(res.data?.sessions.length, 1)
      assert.equal(res.data?.prompts.length, 1)
      assert.equal(res.data?.totalResults, 3)

      const req = mock.requests.at(-1)!
      const url = new URL(req.url, mock.baseUrl)
      assert.equal(url.pathname, '/api/search')
      assert.equal(url.searchParams.get('format'), 'json')
      assert.equal(url.searchParams.get('project'), 'p1')
      assert.equal(url.searchParams.get('query'), 'citation')
      assert.equal(url.searchParams.get('obs_type'), 'decision')
      assert.equal(url.searchParams.get('type'), 'observations')
      assert.equal(url.searchParams.get('limit'), '5')
      assert.equal(url.searchParams.get('offset'), '2')
      assert.equal(req.headers['x-claude-mem-token'], 'tok-123')
      assert.equal(req.headers.authorization, 'Bearer tok-123')

      // Locked project rejects mismatched request locally
      const mismatch = await client.search({ project: 'p2', query: 'x' })
      assert.equal(mismatch.ok, false)
      assert.equal(mock.requests.length, 1)
    } finally {
      await mock.close()
    }
  })

  it('enforces semantic query length >=3, fallback propagation, and blank short-circuit', async () => {
    const mock = await startMockWorker()
    try {
      const client = createClaudeMemClient({
        enabled: true,
        baseUrl: mock.baseUrl,
        project: 'p1',
      })

      const blank = await client.semanticSearch({ query: '   ' })
      assert.equal(blank.ok, true)
      assert.equal(blank.data?.totalResults, 0)
      assert.equal(mock.requests.length, 0)

      // 2-char query falls back to GET /api/search and propagates 500 error
      mock.setHandler((_req, res) => {
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'boom' }))
      })
      const failedFallback = await client.semanticSearch({ query: 'ai' })
      assert.equal(failedFallback.ok, false)
      assert.equal(failedFallback.offline, true)
      assert.equal(mock.requests.at(-1)?.url.startsWith('/api/search?'), true)

      // >=3 chars hits POST /api/context/semantic with { q, project }
      mock.setHandler((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            observations: [
              { id: 5, project: 'p1' },
              { id: 6, project: 'evil' },
            ],
          }),
        )
      })
      const semantic = await client.semanticSearch({ query: 'rag', limit: 3 })
      assert.equal(semantic.ok, true)
      assert.equal(semantic.data?.fallback, false)
      assert.equal(semantic.data?.observations.length, 1)
      const req = mock.requests.at(-1)!
      assert.equal(req.method, 'POST')
      assert.equal(req.url, '/api/context/semantic')
      assert.deepEqual(JSON.parse(req.body), { q: 'rag', project: 'p1', limit: 3 })
    } finally {
      await mock.close()
    }
  })

  it('enforces timeline anchor XOR query, isError handling, and User Prompt #N exclusion', async () => {
    const mock = await startMockWorker()
    try {
      const client = createClaudeMemClient({
        enabled: true,
        baseUrl: mock.baseUrl,
        project: 'p1',
      })

      const both = await client.timeline({ anchor: 10, query: 'foo' })
      const neither = await client.timeline({})
      assert.equal(both.ok, false)
      assert.equal(neither.ok, false)
      assert.equal(mock.requests.length, 0)

      mock.setHandler((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            isError: true,
            content: [{ type: 'text', text: 'internal secret stack trace' }],
          }),
        )
      })
      const errored = await client.timeline({ anchor: 10 })
      assert.equal(errored.ok, false)
      assert.equal(errored.error?.includes('secret'), false)

      mock.setHandler((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            observations: [
              { id: 101, project: 'p1' },
              { id: 999, project: 'other' },
            ],
            content: [
              {
                type: 'text',
                text: '### User Prompt #42\nSee #101 and #102 and #999',
              },
            ],
          }),
        )
      })
      const ok = await client.timeline({ query: 'search' })
      assert.equal(ok.ok, true)
      assert.deepEqual(ok.data?.observationIds, [101, 102])
      assert.equal(ok.data?.observations.length, 1)
    } finally {
      await mock.close()
    }
  })

  it('sends countAccess: false on batch and enforces project filtering', async () => {
    const mock = await startMockWorker()
    try {
      mock.setHandler((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify([
            { id: 1, project: 'p1' },
            { id: 2, project: 'other' },
          ]),
        )
      })
      const client = createClaudeMemClient({
        enabled: true,
        baseUrl: mock.baseUrl,
        project: 'p1',
      })
      const res = await client.getObservationsBatch({ ids: [1, 2] })
      assert.equal(res.ok, true)
      assert.equal(res.data?.length, 1)
      assert.deepEqual(JSON.parse(mock.requests.at(-1)!.body), {
        ids: [1, 2],
        project: 'p1',
        countAccess: false,
      })
    } finally {
      await mock.close()
    }
  })

  it('keeps saveMemory disabled by default, scrubs before save, and detects 2xx refusals', async () => {
    const mock = await startMockWorker()
    try {
      const client = createClaudeMemClient({
        enabled: true,
        baseUrl: mock.baseUrl,
        project: 'p1',
      })

      const defaultRefused = await client.saveMemory({ text: 'hello' })
      assert.equal(defaultRefused.ok, false)
      assert.equal(defaultRefused.disabled, true)
      assert.equal(mock.requests.length, 0)

      const emptyAfterScrub = await client.saveMemory({
        allowSave: true,
        text: '   <private>secret</private>   ',
      })
      assert.equal(emptyAfterScrub.ok, false)
      assert.equal(mock.requests.length, 0)

      mock.setHandler((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ success: false }))
      })
      const workerRefused = await client.saveMemory({
        allowSave: true,
        text: 'keep <private>drop</private> sk-proj-secret123456',
        title: 'Title Bearer tok_secret_123',
        metadata: { 'sk-key-12345678': 'AIzaSyDummyKey123456' },
      })
      assert.equal(workerRefused.ok, false)
      assert.equal(workerRefused.data?.saved, false)

      const sent = JSON.parse(mock.requests.at(-1)!.body)
      assert.equal(sent.text.includes('drop'), false)
      assert.equal(sent.text.includes('sk-proj-secret123456'), false)
      assert.equal(sent.title.includes('tok_secret_123'), false)
      assert.equal(JSON.stringify(sent.metadata).includes('AIzaSyDummyKey123456'), false)
      assert.equal(JSON.stringify(sent.metadata).includes('sk-key-12345678'), false)
    } finally {
      await mock.close()
    }
  })

  it('rejects 3xx redirects, oversized >1 MiB bodies, truncated Content-Length, and offline workers', async () => {
    const mock = await startMockWorker()
    try {
      const client = createClaudeMemClient({
        enabled: true,
        baseUrl: mock.baseUrl,
        project: 'p1',
      })

      // 3xx redirect rejected
      mock.setHandler((_req, res) => {
        res.writeHead(302, { Location: 'https://evil.example/' })
        res.end()
      })
      const redirectRes = await client.health()
      assert.equal(redirectRes.ok, false)

      // Oversized response > 1 MiB rejected
      mock.setHandler((_req, res) => {
        const big = JSON.stringify({ data: 'x'.repeat(CLAUDE_MEM_MAX_RESPONSE_BYTES + 1024) })
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(big)
      })
      const bigRes = await client.health()
      assert.equal(bigRes.ok, false)

      // Truncated stream (Content-Length mismatch) rejected
      mock.setHandler((_req, res) => {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Length': '500',
        })
        res.write('{"ok":true}')
        res.socket?.destroy()
      })
      const truncRes = await client.health()
      assert.equal(truncRes.ok, false)
      assert.equal(truncRes.offline, true)
    } finally {
      await mock.close()
    }

    // Offline / closed port degrades gracefully
    const offlineClient = createClaudeMemClient({
      enabled: true,
      baseUrl: mock.baseUrl,
      project: 'p1',
    })
    const offlineRes = await offlineClient.health()
    assert.equal(offlineRes.ok, false)
    assert.equal(offlineRes.offline, true)
  })

  it('wires opt-in Claude-Mem client and recall cleanly into server-runtime (disabled by default)', async () => {
    const presets = getServerClaudeMemMcpPresets()
    assert.equal(presets.stdio.command, 'npx')
    assert.deepEqual(presets.stdio.args, ['-y', 'claude-mem@17.18.1', 'mcp'])
    assert.equal(presets.hosted.url, 'https://cmem.ai/api/mcp')

    const mock = await startMockWorker()
    try {
      const disabledConfig = {
        claudeMemEnabled: false,
        claudeMemUrl: mock.baseUrl,
        claudeMemProject: 'deepfolio',
      } as unknown as RuntimeConfig

      assert.equal(createServerClaudeMemClient(disabledConfig).isEnabled(), false)
      assert.deepEqual(await recallServerClaudeMemContext(disabledConfig, 'deep research'), [])
      assert.equal(mock.requests.length, 0)

      mock.setHandler((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            observations: [
              { id: 1, project: 'deepfolio', title: 'Decision', text: 'Keep citations strict' },
              { id: 2, project: 'other-project', title: 'Leak', text: 'Must be dropped' },
            ],
          }),
        )
      })

      const enabledConfig = {
        claudeMemEnabled: true,
        claudeMemUrl: mock.baseUrl,
        claudeMemProject: 'deepfolio',
      } as unknown as RuntimeConfig

      const notes = await recallServerClaudeMemContext(enabledConfig, 'citations', { limit: 3 })
      assert.deepEqual(notes, ['[Claude-Mem] Decision: Keep citations strict'])
      assert.equal(mock.requests.length, 1)
      assert.equal(mock.requests[0]?.url, '/api/context/semantic')
    } finally {
      await mock.close()
    }

    const offlineConfig = {
      claudeMemEnabled: true,
      claudeMemUrl: mock.baseUrl,
      claudeMemProject: 'deepfolio',
    } as unknown as RuntimeConfig
    assert.deepEqual(await recallServerClaudeMemContext(offlineConfig, 'offline test'), [])
  })
})
