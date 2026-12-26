/**
 * Opt-in, disabled-by-default client and MCP preset helpers for Claude-Mem
 * (`https://github.com/thedotmack/claude-mem`, worker default `http://127.0.0.1:37777`).
 *
 * Enforces verified routes, loopback-only default URL validation (HTTPS required
 * when remote is explicitly opted in), no redirects, bounded 1 MiB reads,
 * Content-Length completeness checks, linear-time quote-aware `<private>`
 * scrubbing, recursive secret redaction, and fail-closed project isolation.
 */

export const CLAUDE_MEM_DEFAULT_URL = 'http://127.0.0.1:37777'
export const CLAUDE_MEM_USER_AGENT = 'claude-mem-deepfolio/0.1.0'
export const CLAUDE_MEM_MAX_RESPONSE_BYTES = 1024 * 1024
export const CLAUDE_MEM_DEFAULT_TIMEOUT_MS = 10_000

export const CLAUDE_MEM_STDIO_MCP_PRESET = {
  name: 'claude-mem',
  transport: 'stdio',
  command: 'npx',
  args: ['-y', 'claude-mem@17.18.1', 'mcp'],
  installCommand: 'npx claude-mem install',
  requirements: 'Node ^20.19.0 || >=22.12.0 and Bun >=1.2.16',
  requiresApiKey: false,
} as const

export const CLAUDE_MEM_HOSTED_MCP_PRESET = {
  name: 'claude-mem-hosted',
  transport: 'streamable-http',
  url: 'https://cmem.ai/api/mcp',
  authMode: 'oauth2-pkce-dcr',
  oauthRegisterUrl: 'https://cmem.ai/oauth/register',
  requiresStaticApiKey: false,
} as const

export interface ClaudeMemMcpPresets {
  stdio: {
    name: string
    transport: 'stdio'
    command: string
    args: string[]
    installCommand: string
    requirements: string
    requiresApiKey: boolean
  }
  hosted: {
    name: string
    transport: 'streamable-http'
    url: string
    authMode: 'oauth2-pkce-dcr'
    oauthRegisterUrl: string
    requiresStaticApiKey: boolean
  }
}

export function getClaudeMemMcpPresets(): ClaudeMemMcpPresets {
  return {
    stdio: {
      ...CLAUDE_MEM_STDIO_MCP_PRESET,
      args: [...CLAUDE_MEM_STDIO_MCP_PRESET.args],
    },
    hosted: {
      ...CLAUDE_MEM_HOSTED_MCP_PRESET,
    },
  }
}

export interface ClaudeMemClientConfig {
  enabled?: boolean
  baseUrl?: string
  allowRemote?: boolean
  allowSave?: boolean
  project?: string
  workspaceDir?: string
  token?: string
  timeoutMs?: number
  fetch?: typeof globalThis.fetch
}

export interface ClaudeMemRecord {
  project?: unknown
  [key: string]: unknown
}

export interface ClaudeMemResult<T> {
  ok: boolean
  offline: boolean
  disabled?: boolean
  status?: number
  error?: string
  data?: T
}

export interface ClaudeMemSearchParams {
  project?: string
  query?: string
  obsType?: string
  resultType?: string
  limit?: number
  offset?: number
}

export interface ClaudeMemSearchResult {
  observations: ClaudeMemRecord[]
  sessions: ClaudeMemRecord[]
  prompts: ClaudeMemRecord[]
  results: ClaudeMemRecord[]
  totalResults: number
}

export interface ClaudeMemSemanticParams {
  project?: string
  query: string
  limit?: number
}

export interface ClaudeMemSemanticResult extends ClaudeMemSearchResult {
  fallback: boolean
}

export interface ClaudeMemTimelineParams {
  project?: string
  anchor?: number | string
  query?: string
  depthBefore?: number
  depthAfter?: number
}

export interface ClaudeMemTimelineResult {
  observationIds: number[]
  observations: ClaudeMemRecord[]
  rawText?: string
}

export interface ClaudeMemBatchParams {
  project?: string
  ids: Array<number | string>
}

export interface ClaudeMemSaveParams {
  project?: string
  text: string
  title?: string
  metadata?: Record<string, unknown>
  allowSave?: boolean
}

export interface ClaudeMemSaveResult {
  saved: boolean
  id?: string | number
}

const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/
const FORBIDDEN_REQUEST_HEADERS = new Set(['origin', 'referer'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isAsciiWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f'
}

// Pure-TS synchronous SHA-256 (FIPS 180-4) so lib/core stays browser- & Node-isomorphic.
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input)
  const bitLen = bytes.length * 8
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64
  const padded = new Uint8Array(paddedLen)
  padded.set(bytes)
  padded[bytes.length] = 0x80

  const view = new DataView(padded.buffer)
  const hi = Math.floor(bitLen / 0x100000000)
  const lo = bitLen >>> 0
  view.setUint32(paddedLen - 8, hi, false)
  view.setUint32(paddedLen - 4, lo, false)

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ])
  const w = new Uint32Array(64)

  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n))

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false)
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3)
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }

    let a = h[0]!
    let b = h[1]!
    let c = h[2]!
    let d = h[3]!
    let e = h[4]!
    let f = h[5]!
    let g = h[6]!
    let hh = h[7]!

    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (hh + s1 + ch + SHA256_K[i]! + w[i]!) >>> 0
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (s0 + maj) >>> 0

      hh = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }

    h[0] = (h[0]! + a) >>> 0
    h[1] = (h[1]! + b) >>> 0
    h[2] = (h[2]! + c) >>> 0
    h[3] = (h[3]! + d) >>> 0
    h[4] = (h[4]! + e) >>> 0
    h[5] = (h[5]! + f) >>> 0
    h[6] = (h[6]! + g) >>> 0
    h[7] = (h[7]! + hh) >>> 0
  }

  return Array.from(h, (word) => word.toString(16).padStart(8, '0')).join('')
}

export function deriveClaudeMemProject(workspaceDir: string): string {
  if (typeof workspaceDir !== 'string' || CONTROL_CHARS_RE.test(workspaceDir)) {
    throw new Error('Claude-Mem workspaceDir must be a valid path without control characters')
  }
  const trimmed = workspaceDir.trim()
  if (!trimmed) {
    throw new Error('Claude-Mem workspaceDir must not be empty')
  }
  const unixNormalized = trimmed.replaceAll('\\', '/').replace(/\/+$/, '') || '/'
  const parts = unixNormalized.split('/').filter(Boolean)
  const rawBase = parts.at(-1) ?? 'workspace'
  const base = rawBase.replace(/[^A-Za-z0-9._-]/g, '-') || 'workspace'
  const hash8 = sha256Hex(unixNormalized).slice(0, 8)
  return `${base}-${hash8}`
}

export function validateClaudeMemProject(project: unknown, lockedProject?: string): string {
  if (typeof project !== 'string' || CONTROL_CHARS_RE.test(project)) {
    throw new Error('Claude-Mem project must be a non-empty string without control characters')
  }
  const trimmed = project.trim()
  if (!trimmed) {
    throw new Error('Claude-Mem project must not be empty')
  }
  if (lockedProject !== undefined && trimmed !== lockedProject) {
    throw new Error('Claude-Mem project does not match the configured project lock')
  }
  return trimmed
}

function isIpv4Loopback(host: string): boolean {
  const parts = host.split('.')
  if (parts.length !== 4) return false
  const nums = parts.map((part) => (/^\d+$/.test(part) ? Number(part) : -1))
  if (nums.some((n) => n < 0 || n > 255)) return false
  return nums[0] === 127
}

function isIpv6Loopback(rawHost: string): boolean {
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost
  const lower = host.toLowerCase()
  if (lower === '::1' || lower === '0:0:0:0:0:0:0:1') return true

  // IPv4-mapped IPv6 loopback in dotted-quad or WHATWG-normalized hex form (e.g. ::ffff:7f00:1)
  if (lower.startsWith('::ffff:')) {
    const tail = lower.slice('::ffff:'.length)
    if (isIpv4Loopback(tail)) return true
    const hexParts = tail.split(':')
    if (hexParts.length === 2 && hexParts.every((p) => /^[0-9a-f]{1,4}$/.test(p))) {
      const hi = Number.parseInt(hexParts[0]!, 16)
      return hi >> 8 === 127
    }
  }
  if (lower.startsWith('0:0:0:0:0:ffff:')) {
    const tail = lower.slice('0:0:0:0:0:ffff:'.length)
    if (isIpv4Loopback(tail)) return true
    const hexParts = tail.split(':')
    if (hexParts.length === 2 && hexParts.every((p) => /^[0-9a-f]{1,4}$/.test(p))) {
      const hi = Number.parseInt(hexParts[0]!, 16)
      return hi >> 8 === 127
    }
  }
  return false
}

export function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase()
  if (!lower) return false
  if (lower === 'localhost') return true
  return isIpv4Loopback(lower) || isIpv6Loopback(lower)
}

export function validateClaudeMemWorkerUrl(
  rawUrl = CLAUDE_MEM_DEFAULT_URL,
  options: { allowRemote?: boolean; token?: string } = {},
): URL {
  if (typeof rawUrl !== 'string' || CONTROL_CHARS_RE.test(rawUrl)) {
    throw new Error('Claude-Mem worker URL contains invalid control characters')
  }
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    throw new Error('Claude-Mem worker URL must not be empty')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('Claude-Mem worker URL is invalid')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Claude-Mem worker URL must use http:// or https://')
  }
  if (parsed.username || parsed.password) {
    throw new Error('Claude-Mem worker URL must not embed credentials')
  }
  if (!parsed.hostname) {
    throw new Error('Claude-Mem worker URL is missing a hostname')
  }
  const loopback = isLoopbackHostname(parsed.hostname)
  if (!loopback) {
    if (!options.allowRemote) {
      throw new Error('Claude-Mem worker URL must be a loopback address unless allowRemote is true')
    }
    if (parsed.protocol !== 'https:') {
      throw new Error('Remote Claude-Mem worker URLs require https://')
    }
  }
  return parsed
}

function validateOptionalToken(token: string | undefined): string | undefined {
  if (token === undefined) return undefined
  if (typeof token !== 'string' || CONTROL_CHARS_RE.test(token)) {
    throw new Error('Claude-Mem token contains invalid control characters')
  }
  const trimmed = token.trim()
  return trimmed || undefined
}

function matchesIgnoreCaseAt(input: string, index: number, lowerAscii: string): boolean {
  if (index + lowerAscii.length > input.length) return false
  for (let i = 0; i < lowerAscii.length; i += 1) {
    const code = input.charCodeAt(index + i)
    const lowerCode = code >= 65 && code <= 90 ? code + 32 : code
    if (lowerCode !== lowerAscii.charCodeAt(i)) return false
  }
  return true
}

/**
 * Linear-time quote-aware `<private>...</private>` scrubber.
 * Handles nested tags innermost-first, `<` / `>` inside single/double-quoted attributes,
 * stray `</private>` normalization, unclosed `<private...` to EOF, and fails closed
 * (returns `{ text: '', ok: false }`) if the step budget is ever exceeded.
 */
export function stripPrivateTags(
  input: string,
  options: { maxSteps?: number } = {},
): { text: string; ok: boolean } {
  if (typeof input !== 'string') return { text: '', ok: false }
  const len = input.length
  if (len === 0) return { text: '', ok: true }

  const maxSteps = options.maxSteps ?? len * 4 + 64
  let steps = 0
  const chunks: string[] = []
  let keepStart = 0
  let depth = 0
  let cursor = 0

  while (cursor < len) {
    if (++steps > maxSteps) {
      return { text: '', ok: false }
    }

    const lt = input.indexOf('<', cursor)
    if (lt === -1) {
      break
    }

    const nextCode = lt + 1 < len ? input.charCodeAt(lt + 1) : 0
    // Closing tag: </private ...> ('/' === 47)
    if (nextCode === 47 && matchesIgnoreCaseAt(input, lt + 2, 'private')) {
      const afterName = lt + 9
      const nextChar = afterName < len ? input[afterName]! : ''
      if (nextChar === '>' || isAsciiWhitespace(nextChar)) {
        let pos = afterName
        let quote: '"' | "'" | null = null
        let closed = false
        while (pos < len) {
          if (++steps > maxSteps) return { text: '', ok: false }
          const ch = input[pos]!
          if (quote !== null) {
            if (ch === quote) {
              quote = null
            }
            pos += 1
          } else if (ch === '"' || ch === "'") {
            quote = ch
            pos += 1
          } else if (ch === '>') {
            closed = true
            pos += 1
            break
          } else if (ch === '<') {
            break
          } else {
            pos += 1
          }
        }
        if (closed) {
          if (depth > 0) {
            depth -= 1
            if (depth === 0) {
              keepStart = pos
            }
          } else {
            if (keepStart !== -1 && lt > keepStart) {
              chunks.push(input.slice(keepStart, lt))
            }
            keepStart = pos
          }
          cursor = pos
          continue
        }
        cursor = pos
        continue
      }
    }

    // Opening tag: <private ...> ('p' === 112, 'P' === 80)
    if ((nextCode === 112 || nextCode === 80) && matchesIgnoreCaseAt(input, lt + 1, 'private')) {
      const afterName = lt + 8
      const nextChar = afterName < len ? input[afterName]! : ''
      if (
        afterName === len ||
        nextChar === '>' ||
        nextChar === '/' ||
        isAsciiWhitespace(nextChar)
      ) {
        let pos = afterName
        let quote: '"' | "'" | null = null
        let closed = false
        let hitUnquotedLt = false
        let prevNonSpace = ''

        while (pos < len) {
          if (++steps > maxSteps) return { text: '', ok: false }
          const ch = input[pos]!
          if (quote !== null) {
            if (ch === quote) {
              quote = null
            }
            pos += 1
          } else if (ch === '"' || ch === "'") {
            quote = ch
            prevNonSpace = ch
            pos += 1
          } else if (ch === '>') {
            closed = true
            pos += 1
            break
          } else if (ch === '<') {
            hitUnquotedLt = true
            break
          } else {
            if (!isAsciiWhitespace(ch)) prevNonSpace = ch
            pos += 1
          }
        }

        if (closed) {
          if (depth === 0 && keepStart !== -1 && lt > keepStart) {
            chunks.push(input.slice(keepStart, lt))
          }
          if (prevNonSpace !== '/') {
            depth += 1
            keepStart = -1
          } else if (depth === 0) {
            keepStart = pos
          }
          cursor = pos
          continue
        }

        if (!hitUnquotedLt) {
          // Unclosed <private... reaching EOF: scrub through EOF.
          if (depth === 0 && keepStart !== -1 && lt > keepStart) {
            chunks.push(input.slice(keepStart, lt))
          }
          keepStart = -1
          cursor = len
          break
        }

        cursor = pos
        continue
      }
    }

    cursor = lt + 1
  }

  if (depth === 0 && keepStart !== -1) {
    if (chunks.length === 0) {
      return { text: keepStart === 0 ? input : input.slice(keepStart), ok: true }
    }
    if (keepStart < len) {
      chunks.push(input.slice(keepStart))
    }
  }

  return { text: chunks.join(''), ok: true }
}

const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi,
    '[REDACTED_PEM]',
  ],
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*/gi, '[REDACTED_PEM]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, '[REDACTED]'],
  [
    /(?<![A-Za-z0-9])sk-(?:proj-|ant-[a-z0-9]+-|live-|test-)?[A-Za-z0-9_-]{8,}(?![A-Za-z0-9])/gi,
    '[REDACTED]',
  ],
  [/(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{12,}(?![A-Za-z0-9])/gi, '[REDACTED]'],
  [/(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9_]{8,}(?![A-Za-z0-9])/gi, '[REDACTED]'],
  [/(?<![A-Za-z0-9])AIza[A-Za-z0-9_-]{12,}(?![A-Za-z0-9])/gi, '[REDACTED]'],
  [/(?<![A-Za-z0-9])AKIA[A-Z0-9]{12,}(?![A-Za-z0-9])/gi, '[REDACTED]'],
  [/(?<![A-Za-z0-9])xox[bpas]-[A-Za-z0-9-]{8,}(?![A-Za-z0-9])/gi, '[REDACTED]'],
]

export function redactClaudeMemSecrets(text: string): string {
  let result = text
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    result = result.replace(pattern, replacement)
  }
  return result
}

export function sanitizeClaudeMemText(
  text: string,
  options: { maxSteps?: number } = {},
): { text: string; ok: boolean } {
  const scrubbed = stripPrivateTags(text, options)
  if (!scrubbed.ok) return { text: '', ok: false }
  return { text: redactClaudeMemSecrets(scrubbed.text), ok: true }
}

function sanitizeMetadataValue(
  value: unknown,
  seen: WeakSet<object>,
  depth: number,
  options: { maxSteps?: number },
): { value: unknown; ok: boolean } {
  if (depth > 32) return { value: '[TRUNCATED]', ok: true }
  if (typeof value === 'string') {
    const cleaned = sanitizeClaudeMemText(value, options)
    return cleaned.ok ? { value: cleaned.text, ok: true } : { value: undefined, ok: false }
  }
  if (value === null || typeof value !== 'object') {
    return { value, ok: true }
  }
  if (seen.has(value)) return { value: '[CIRCULAR]', ok: true }
  seen.add(value)

  if (Array.isArray(value)) {
    const next: unknown[] = []
    for (const item of value) {
      const cleaned = sanitizeMetadataValue(item, seen, depth + 1, options)
      if (!cleaned.ok) return { value: undefined, ok: false }
      next.push(cleaned.value)
    }
    return { value: next, ok: true }
  }

  const out: Record<string, unknown> = {}
  for (const [rawKey, rawVal] of Object.entries(value)) {
    const cleanedKey = sanitizeClaudeMemText(rawKey, options)
    if (!cleanedKey.ok) return { value: undefined, ok: false }
    const cleanedVal = sanitizeMetadataValue(rawVal, seen, depth + 1, options)
    if (!cleanedVal.ok) return { value: undefined, ok: false }
    out[cleanedKey.text] = cleanedVal.value
  }
  return { value: out, ok: true }
}

export function sanitizeClaudeMemMetadata(
  metadata: Record<string, unknown>,
  options: { maxSteps?: number } = {},
): { metadata: Record<string, unknown>; ok: boolean } {
  const cleaned = sanitizeMetadataValue(metadata, new WeakSet(), 0, options)
  if (!cleaned.ok || !isRecord(cleaned.value)) {
    return { metadata: {}, ok: false }
  }
  return { metadata: cleaned.value, ok: true }
}

export function filterByClaudeMemProject<T extends ClaudeMemRecord>(
  items: unknown[],
  project: string,
): T[] {
  return items.filter(
    (item): item is T =>
      isRecord(item) && typeof item.project === 'string' && item.project === project,
  )
}

function buildSafeHeaders(options: {
  includeAuth: boolean
  token?: string
  hasJsonBody: boolean
}): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': CLAUDE_MEM_USER_AGENT,
  }
  if (options.hasJsonBody) {
    headers['Content-Type'] = 'application/json'
  }
  if (options.includeAuth && options.token) {
    headers['X-Claude-Mem-Token'] = options.token
    headers.Authorization = `Bearer ${options.token}`
  }
  for (const key of Object.keys(headers)) {
    const lower = key.toLowerCase()
    if (FORBIDDEN_REQUEST_HEADERS.has(lower) || lower.startsWith('sec-fetch-')) {
      delete headers[key]
    }
  }
  return headers
}

async function readBoundedResponseJson(
  response: Response,
  maxBytes = CLAUDE_MEM_MAX_RESPONSE_BYTES,
): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  const rawContentLength = response.headers.get('content-length')
  let expectedLength: number | null = null
  if (rawContentLength !== null) {
    const trimmedLen = rawContentLength.trim()
    if (!/^\d+$/.test(trimmedLen)) {
      await response.body?.cancel().catch(() => undefined)
      return { ok: false, error: 'Claude-Mem response had an invalid Content-Length header' }
    }
    expectedLength = Number(trimmedLen)
    if (!Number.isSafeInteger(expectedLength) || expectedLength > maxBytes) {
      await response.body?.cancel().catch(() => undefined)
      return { ok: false, error: 'Claude-Mem response exceeded 1 MiB limit' }
    }
  }

  let rawText = ''
  let totalBytes = 0

  if (response.body) {
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        totalBytes += value.byteLength
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined)
          return { ok: false, error: 'Claude-Mem response exceeded 1 MiB limit' }
        }
        chunks.push(value)
      }
    } catch {
      await reader.cancel().catch(() => undefined)
      return { ok: false, error: 'Claude-Mem response stream was interrupted' }
    } finally {
      reader.releaseLock()
    }

    if (expectedLength !== null && totalBytes < expectedLength) {
      return { ok: false, error: 'Claude-Mem response stream was truncated before Content-Length' }
    }

    const combined = new Uint8Array(totalBytes)
    let offset = 0
    for (const chunk of chunks) {
      combined.set(chunk, offset)
      offset += chunk.byteLength
    }
    rawText = new TextDecoder().decode(combined)
  } else {
    rawText = await response.text()
    totalBytes = new TextEncoder().encode(rawText).byteLength
    if (totalBytes > maxBytes) {
      return { ok: false, error: 'Claude-Mem response exceeded 1 MiB limit' }
    }
    if (expectedLength !== null && totalBytes < expectedLength) {
      return { ok: false, error: 'Claude-Mem response was truncated before Content-Length' }
    }
  }

  if (!rawText.trim()) {
    return { ok: true, data: {} }
  }

  try {
    return { ok: true, data: JSON.parse(rawText) }
  } catch {
    return { ok: false, error: 'Claude-Mem returned malformed JSON' }
  }
}

function normalizeSearchPayload(data: unknown, project: string): ClaudeMemSearchResult {
  if (Array.isArray(data)) {
    const filtered = filterByClaudeMemProject(data, project)
    return {
      observations: filtered,
      sessions: [],
      prompts: [],
      results: filtered,
      totalResults: filtered.length,
    }
  }
  if (!isRecord(data)) {
    return { observations: [], sessions: [], prompts: [], results: [], totalResults: 0 }
  }

  const observations = Array.isArray(data.observations)
    ? filterByClaudeMemProject(data.observations, project)
    : []
  const sessions = Array.isArray(data.sessions)
    ? filterByClaudeMemProject(data.sessions, project)
    : []
  const prompts = Array.isArray(data.prompts) ? filterByClaudeMemProject(data.prompts, project) : []
  const results = Array.isArray(data.results)
    ? filterByClaudeMemProject(data.results, project)
    : [...observations, ...sessions, ...prompts]

  const countFromBuckets = observations.length + sessions.length + prompts.length
  const totalResults = countFromBuckets > 0 ? countFromBuckets : results.length

  return {
    observations,
    sessions,
    prompts,
    results,
    totalResults,
  }
}

function extractObservationIdsFromText(text: string): number[] {
  const withoutPrompts = text.replace(/User\s+Prompt\s*#\d+/gi, '')
  const ids = new Set<number>()
  for (const match of withoutPrompts.matchAll(/#(\d+)\b/g)) {
    const parsed = Number(match[1])
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      ids.add(parsed)
    }
  }
  return [...ids]
}

function extractTimelineText(data: Record<string, unknown>): string | undefined {
  if (typeof data.timeline === 'string') return data.timeline
  if (typeof data.markdown === 'string') return data.markdown
  if (Array.isArray(data.content)) {
    const texts = data.content
      .filter((item): item is { type?: unknown; text?: unknown } => isRecord(item))
      .filter((item) => item.type === 'text' && typeof item.text === 'string')
      .map((item) => item.text as string)
    if (texts.length > 0) return texts.join('\n')
  }
  return undefined
}

function hasNodeRuntime(): boolean {
  const proc = (globalThis as { process?: { versions?: { node?: unknown } } }).process
  return typeof proc?.versions?.node === 'string'
}

interface NodeIncomingMessage {
  statusCode?: number
  headers: Record<string, string | string[] | undefined>
  on(event: 'data', listener: (chunk: Uint8Array) => void): void
  on(event: 'end', listener: () => void): void
  on(event: 'aborted', listener: () => void): void
  on(event: 'close', listener: () => void): void
  on(event: 'error', listener: (err: unknown) => void): void
  destroy(): void
}

interface NodeClientRequest {
  on(event: 'error', listener: (err: unknown) => void): void
  on(event: 'timeout', listener: () => void): void
  write(chunk: string): void
  end(): void
  destroy(err?: Error): void
}

interface NodeHttpModule {
  request(
    url: URL,
    options: {
      method: string
      headers: Record<string, string>
      timeout: number
      agent?: false
    },
    callback: (res: NodeIncomingMessage) => void,
  ): NodeClientRequest
}

async function nodeHttpRequestJson(
  endpoint: URL,
  options: {
    method: 'GET' | 'POST'
    headers: Record<string, string>
    body?: string
    timeoutMs: number
    maxBytes?: number
    signal?: AbortSignal
  },
): Promise<ClaudeMemResult<unknown>> {
  const maxBytes = options.maxBytes ?? CLAUDE_MEM_MAX_RESPONSE_BYTES
  if (options.signal?.aborted) {
    return { ok: false, offline: true, error: 'Claude-Mem request was aborted' }
  }

  const moduleSpecifier = endpoint.protocol === 'https:' ? 'node:https' : 'node:http'
  const httpMod = (await import(/* @vite-ignore */ moduleSpecifier)) as NodeHttpModule

  return new Promise<ClaudeMemResult<unknown>>((resolve) => {
    let settled = false
    const finish = (result: ClaudeMemResult<unknown>) => {
      if (settled) return
      settled = true
      if (options.signal) {
        options.signal.removeEventListener('abort', onAbort)
      }
      resolve(result)
    }

    const req = httpMod.request(
      endpoint,
      {
        method: options.method,
        headers: options.headers,
        timeout: options.timeoutMs,
        agent: false,
      },
      (res) => {
        const status = res.statusCode ?? 0
        if (status >= 300 && status < 400) {
          res.destroy()
          finish({
            ok: false,
            offline: true,
            status,
            error: 'Claude-Mem worker redirects are disallowed',
          })
          return
        }

        const rawLenHeader = res.headers['content-length']
        const rawLen = Array.isArray(rawLenHeader) ? rawLenHeader[0] : rawLenHeader
        let expectedLength: number | null = null
        if (rawLen !== undefined) {
          const trimmedLen = rawLen.trim()
          if (!/^\d+$/.test(trimmedLen)) {
            res.destroy()
            finish({
              ok: false,
              offline: true,
              status,
              error: 'Claude-Mem response had an invalid Content-Length header',
            })
            return
          }
          expectedLength = Number(trimmedLen)
          if (!Number.isSafeInteger(expectedLength) || expectedLength > maxBytes) {
            res.destroy()
            finish({
              ok: false,
              offline: true,
              status,
              error: 'Claude-Mem response exceeded 1 MiB limit',
            })
            return
          }
        }

        const chunks: Uint8Array[] = []
        let totalBytes = 0
        let ended = false

        res.on('data', (chunk: Uint8Array) => {
          totalBytes += chunk.byteLength
          if (totalBytes > maxBytes) {
            res.destroy()
            finish({
              ok: false,
              offline: true,
              status,
              error: 'Claude-Mem response exceeded 1 MiB limit',
            })
            return
          }
          chunks.push(chunk)
        })

        res.on('end', () => {
          ended = true
          if (expectedLength !== null && totalBytes < expectedLength) {
            finish({
              ok: false,
              offline: true,
              status,
              error: 'Claude-Mem response stream was truncated before Content-Length',
            })
            return
          }

          const combined = new Uint8Array(totalBytes)
          let offset = 0
          for (const chunk of chunks) {
            combined.set(chunk, offset)
            offset += chunk.byteLength
          }

          const rawText = new TextDecoder().decode(combined)
          let parsed: unknown = {}
          if (rawText.trim()) {
            try {
              parsed = JSON.parse(rawText)
            } catch {
              finish({
                ok: false,
                offline: true,
                status,
                error: 'Claude-Mem returned malformed JSON',
              })
              return
            }
          }

          if (status < 200 || status >= 300) {
            finish({
              ok: false,
              offline: status >= 500,
              status,
              error: `Claude-Mem worker returned HTTP ${status}`,
            })
            return
          }

          finish({
            ok: true,
            offline: false,
            status,
            data: parsed,
          })
        })

        res.on('aborted', () => {
          if (!ended) {
            finish({
              ok: false,
              offline: true,
              status,
              error: 'Claude-Mem response stream was interrupted',
            })
          }
        })

        res.on('close', () => {
          if (!ended) {
            finish({
              ok: false,
              offline: true,
              status,
              error: 'Claude-Mem response stream was truncated',
            })
          }
        })

        res.on('error', () => {
          finish({
            ok: false,
            offline: true,
            status,
            error: 'Claude-Mem response stream failed',
          })
        })
      },
    )

    const onAbort = () => {
      req.destroy(new Error('Aborted'))
      finish({ ok: false, offline: true, error: 'Claude-Mem request was aborted' })
    }

    if (options.signal) {
      options.signal.addEventListener('abort', onAbort, { once: true })
    }

    req.on('timeout', () => {
      req.destroy(new Error('Timeout'))
      finish({ ok: false, offline: true, error: 'Claude-Mem worker request timed out' })
    })

    req.on('error', () => {
      finish({ ok: false, offline: true, error: 'Claude-Mem worker is unreachable' })
    })

    if (options.body !== undefined) {
      req.write(options.body)
    }
    req.end()
  })
}

export class ClaudeMemClient {
  private readonly enabled: boolean
  private readonly baseUrl: URL
  private readonly allowSave: boolean
  private readonly lockedProject: string | undefined
  private readonly token: string | undefined
  private readonly timeoutMs: number
  private readonly customFetch: typeof globalThis.fetch | undefined

  constructor(config: ClaudeMemClientConfig = {}) {
    this.enabled = config.enabled === true
    this.allowSave = config.allowSave === true
    this.token = validateOptionalToken(config.token)
    this.baseUrl = validateClaudeMemWorkerUrl(config.baseUrl ?? CLAUDE_MEM_DEFAULT_URL, {
      allowRemote: config.allowRemote === true,
      token: this.token,
    })
    const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
      ?.env
    const envProjectRaw = env?.CLAUDE_MEM_PROJECT
    const envLocked =
      envProjectRaw !== undefined ? validateClaudeMemProject(envProjectRaw) : undefined

    if (config.project !== undefined) {
      this.lockedProject = validateClaudeMemProject(config.project, envLocked)
    } else if (envLocked !== undefined) {
      this.lockedProject = envLocked
    } else if (config.workspaceDir !== undefined) {
      this.lockedProject = deriveClaudeMemProject(config.workspaceDir)
    } else {
      this.lockedProject = undefined
    }
    this.timeoutMs =
      typeof config.timeoutMs === 'number' &&
      Number.isFinite(config.timeoutMs) &&
      config.timeoutMs > 0
        ? config.timeoutMs
        : CLAUDE_MEM_DEFAULT_TIMEOUT_MS
    this.customFetch = config.fetch
  }

  isEnabled(): boolean {
    return this.enabled
  }

  getLockedProject(): string | undefined {
    return this.lockedProject
  }

  private resolveProject(project?: string): string {
    const candidate = project ?? this.lockedProject
    return validateClaudeMemProject(candidate, this.lockedProject)
  }

  private async requestJson(
    pathWithQuery: string,
    options: {
      method: 'GET' | 'POST'
      includeAuth: boolean
      body?: Record<string, unknown>
      signal?: AbortSignal
    },
  ): Promise<ClaudeMemResult<unknown>> {
    if (!this.enabled) {
      return {
        ok: false,
        offline: false,
        disabled: true,
        error: 'Claude-Mem integration is disabled',
      }
    }

    const endpoint = new URL(pathWithQuery, this.baseUrl)
    const headers = buildSafeHeaders({
      includeAuth: options.includeAuth,
      token: this.token,
      hasJsonBody: options.body !== undefined,
    })
    const bodyText = options.body !== undefined ? JSON.stringify(options.body) : undefined

    if (!this.customFetch && hasNodeRuntime()) {
      return nodeHttpRequestJson(endpoint, {
        method: options.method,
        headers,
        body: bodyText,
        timeoutMs: this.timeoutMs,
        signal: options.signal,
      })
    }

    const fetchImpl = this.customFetch ?? globalThis.fetch
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs)
    const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal

    let response: Response
    try {
      response = await fetchImpl(endpoint.toString(), {
        method: options.method,
        headers,
        body: bodyText,
        redirect: 'manual',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal,
      })
    } catch {
      return {
        ok: false,
        offline: true,
        error: 'Claude-Mem worker is unreachable',
      }
    }

    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel().catch(() => undefined)
      return {
        ok: false,
        offline: true,
        status: response.status,
        error: 'Claude-Mem worker redirects are disallowed',
      }
    }

    const parsed = await readBoundedResponseJson(response)
    if (!parsed.ok) {
      return {
        ok: false,
        offline: true,
        status: response.status,
        error: parsed.error,
      }
    }

    if (!response.ok) {
      return {
        ok: false,
        offline: response.status >= 500,
        status: response.status,
        error: `Claude-Mem worker returned HTTP ${response.status}`,
      }
    }

    return {
      ok: true,
      offline: false,
      status: response.status,
      data: parsed.data,
    }
  }

  async health(signal?: AbortSignal): Promise<ClaudeMemResult<Record<string, unknown>>> {
    if (!this.enabled) {
      return {
        ok: false,
        offline: false,
        disabled: true,
        error: 'Claude-Mem integration is disabled',
      }
    }
    const res = await this.requestJson('/api/health', {
      method: 'GET',
      includeAuth: false,
      signal,
    })
    if (!res.ok) return res as ClaudeMemResult<Record<string, unknown>>
    return {
      ok: true,
      offline: false,
      status: res.status,
      data: isRecord(res.data) ? res.data : { value: res.data },
    }
  }

  async search(
    params: ClaudeMemSearchParams = {},
    signal?: AbortSignal,
  ): Promise<ClaudeMemResult<ClaudeMemSearchResult>> {
    if (!this.enabled) {
      return {
        ok: false,
        offline: false,
        disabled: true,
        error: 'Claude-Mem integration is disabled',
      }
    }
    let project: string
    try {
      project = this.resolveProject(params.project)
    } catch (error) {
      return {
        ok: false,
        offline: false,
        error: error instanceof Error ? error.message : 'Invalid project',
      }
    }

    const queryParams = new URLSearchParams({ format: 'json', project })
    if (params.query !== undefined && params.query.trim()) {
      queryParams.set('query', params.query.trim())
    }
    if (params.obsType !== undefined && params.obsType.trim()) {
      queryParams.set('obs_type', params.obsType.trim())
    }
    if (params.resultType !== undefined && params.resultType.trim()) {
      queryParams.set('type', params.resultType.trim())
    }
    if (typeof params.limit === 'number' && Number.isFinite(params.limit) && params.limit > 0) {
      queryParams.set('limit', String(Math.trunc(params.limit)))
    }
    if (typeof params.offset === 'number' && Number.isFinite(params.offset) && params.offset >= 0) {
      queryParams.set('offset', String(Math.trunc(params.offset)))
    }

    const res = await this.requestJson(`/api/search?${queryParams.toString()}`, {
      method: 'GET',
      includeAuth: true,
      signal,
    })
    if (!res.ok) return res as ClaudeMemResult<ClaudeMemSearchResult>

    return {
      ok: true,
      offline: false,
      status: res.status,
      data: normalizeSearchPayload(res.data, project),
    }
  }

  async semanticSearch(
    params: ClaudeMemSemanticParams,
    signal?: AbortSignal,
  ): Promise<ClaudeMemResult<ClaudeMemSemanticResult>> {
    if (!this.enabled) {
      return {
        ok: false,
        offline: false,
        disabled: true,
        error: 'Claude-Mem integration is disabled',
      }
    }
    let project: string
    try {
      project = this.resolveProject(params.project)
    } catch (error) {
      return {
        ok: false,
        offline: false,
        error: error instanceof Error ? error.message : 'Invalid project',
      }
    }

    const trimmedQuery = typeof params.query === 'string' ? params.query.trim() : ''
    if (!trimmedQuery) {
      return {
        ok: true,
        offline: false,
        data: {
          observations: [],
          sessions: [],
          prompts: [],
          results: [],
          totalResults: 0,
          fallback: false,
        },
      }
    }

    if ([...trimmedQuery].length < 3) {
      const fallbackRes = await this.search(
        {
          project,
          query: trimmedQuery,
          limit: params.limit,
        },
        signal,
      )
      if (!fallbackRes.ok || !fallbackRes.data) {
        return {
          ok: false,
          offline: fallbackRes.offline,
          status: fallbackRes.status,
          error: fallbackRes.error ?? 'Claude-Mem fallback search failed',
        }
      }
      return {
        ok: true,
        offline: false,
        status: fallbackRes.status,
        data: { ...fallbackRes.data, fallback: true },
      }
    }

    const body: Record<string, unknown> = {
      q: trimmedQuery,
      project,
    }
    if (typeof params.limit === 'number' && Number.isFinite(params.limit) && params.limit > 0) {
      body.limit = Math.trunc(params.limit)
    }

    const res = await this.requestJson('/api/context/semantic', {
      method: 'POST',
      includeAuth: true,
      body,
      signal,
    })
    if (!res.ok) return res as ClaudeMemResult<ClaudeMemSemanticResult>

    return {
      ok: true,
      offline: false,
      status: res.status,
      data: { ...normalizeSearchPayload(res.data, project), fallback: false },
    }
  }

  async timeline(
    params: ClaudeMemTimelineParams,
    signal?: AbortSignal,
  ): Promise<ClaudeMemResult<ClaudeMemTimelineResult>> {
    if (!this.enabled) {
      return {
        ok: false,
        offline: false,
        disabled: true,
        error: 'Claude-Mem integration is disabled',
      }
    }
    let project: string
    try {
      project = this.resolveProject(params.project)
    } catch (error) {
      return {
        ok: false,
        offline: false,
        error: error instanceof Error ? error.message : 'Invalid project',
      }
    }

    const hasAnchor =
      params.anchor !== undefined && params.anchor !== null && String(params.anchor).trim() !== ''
    const hasQuery = typeof params.query === 'string' && params.query.trim() !== ''
    if (hasAnchor === hasQuery) {
      return {
        ok: false,
        offline: false,
        error: 'Claude-Mem timeline requires exactly one of anchor or query',
      }
    }

    const queryParams = new URLSearchParams({ project })
    if (hasAnchor) {
      queryParams.set('anchor', String(params.anchor).trim())
    } else {
      queryParams.set('query', params.query!.trim())
    }
    if (typeof params.depthBefore === 'number' && Number.isFinite(params.depthBefore)) {
      queryParams.set('depth_before', String(Math.max(0, Math.trunc(params.depthBefore))))
    }
    if (typeof params.depthAfter === 'number' && Number.isFinite(params.depthAfter)) {
      queryParams.set('depth_after', String(Math.max(0, Math.trunc(params.depthAfter))))
    }

    const res = await this.requestJson(`/api/timeline?${queryParams.toString()}`, {
      method: 'GET',
      includeAuth: true,
      signal,
    })
    if (!res.ok) return res as ClaudeMemResult<ClaudeMemTimelineResult>

    if (isRecord(res.data) && res.data.isError === true) {
      return {
        ok: false,
        offline: false,
        status: res.status,
        error: 'Claude-Mem timeline returned an error',
      }
    }

    const rawItems = isRecord(res.data)
      ? Array.isArray(res.data.observations)
        ? res.data.observations
        : Array.isArray(res.data.items)
          ? res.data.items
          : []
      : Array.isArray(res.data)
        ? res.data
        : []

    const excludedCrossProjectIds = new Set<number>()
    for (const item of rawItems) {
      if (isRecord(item) && item.project !== project) {
        const parsedId = Number(item.id)
        if (Number.isSafeInteger(parsedId) && parsedId > 0) {
          excludedCrossProjectIds.add(parsedId)
        }
      }
    }

    const observations = filterByClaudeMemProject(rawItems, project)
    const idSet = new Set<number>()
    for (const obs of observations) {
      const parsedId = Number(obs.id)
      if (Number.isSafeInteger(parsedId) && parsedId > 0) {
        idSet.add(parsedId)
      }
    }

    const rawText = isRecord(res.data) ? extractTimelineText(res.data) : undefined
    if (rawText) {
      for (const id of extractObservationIdsFromText(rawText)) {
        if (!excludedCrossProjectIds.has(id)) {
          idSet.add(id)
        }
      }
    }

    return {
      ok: true,
      offline: false,
      status: res.status,
      data: {
        observationIds: [...idSet],
        observations,
        ...(rawText ? { rawText } : {}),
      },
    }
  }

  async getObservationsBatch(
    params: ClaudeMemBatchParams,
    signal?: AbortSignal,
  ): Promise<ClaudeMemResult<ClaudeMemRecord[]>> {
    if (!this.enabled) {
      return {
        ok: false,
        offline: false,
        disabled: true,
        error: 'Claude-Mem integration is disabled',
      }
    }
    let project: string
    try {
      project = this.resolveProject(params.project)
    } catch (error) {
      return {
        ok: false,
        offline: false,
        error: error instanceof Error ? error.message : 'Invalid project',
      }
    }

    const ids = Array.isArray(params.ids)
      ? params.ids
          .map((id) => (typeof id === 'string' ? id.trim() : id))
          .filter((id) => (typeof id === 'number' ? Number.isFinite(id) : id !== ''))
      : []

    if (ids.length === 0) {
      return { ok: true, offline: false, data: [] }
    }

    const res = await this.requestJson('/api/observations/batch', {
      method: 'POST',
      includeAuth: true,
      body: {
        ids,
        project,
        countAccess: false,
      },
      signal,
    })
    if (!res.ok) return res as ClaudeMemResult<ClaudeMemRecord[]>

    const rawRows = Array.isArray(res.data)
      ? res.data
      : isRecord(res.data) && Array.isArray(res.data.observations)
        ? res.data.observations
        : []

    return {
      ok: true,
      offline: false,
      status: res.status,
      data: filterByClaudeMemProject(rawRows, project),
    }
  }

  async saveMemory(
    params: ClaudeMemSaveParams,
    signal?: AbortSignal,
  ): Promise<ClaudeMemResult<ClaudeMemSaveResult>> {
    if (!this.enabled) {
      return {
        ok: false,
        offline: false,
        disabled: true,
        error: 'Claude-Mem integration is disabled',
      }
    }
    const saveAllowed = params.allowSave !== undefined ? params.allowSave : this.allowSave
    if (!saveAllowed) {
      return {
        ok: false,
        offline: false,
        disabled: true,
        error: 'Claude-Mem memory saving is disabled by default (set allowSave: true to opt in)',
      }
    }

    let project: string
    try {
      project = this.resolveProject(params.project)
    } catch (error) {
      return {
        ok: false,
        offline: false,
        error: error instanceof Error ? error.message : 'Invalid project',
      }
    }

    const cleanedText = sanitizeClaudeMemText(params.text)
    if (!cleanedText.ok || !cleanedText.text.trim()) {
      return {
        ok: false,
        offline: false,
        error: 'Claude-Mem memory text is empty after privacy/secret scrubbing',
      }
    }

    let cleanedTitle: string | undefined
    if (params.title !== undefined) {
      const titleResult = sanitizeClaudeMemText(params.title)
      if (!titleResult.ok) {
        return {
          ok: false,
          offline: false,
          error: 'Claude-Mem title failed privacy scrubbing',
        }
      }
      cleanedTitle = titleResult.text.trim() || undefined
    }

    let cleanedMetadata: Record<string, unknown> | undefined
    if (params.metadata !== undefined) {
      const metaResult = sanitizeClaudeMemMetadata(params.metadata)
      if (!metaResult.ok) {
        return {
          ok: false,
          offline: false,
          error: 'Claude-Mem metadata failed privacy scrubbing',
        }
      }
      cleanedMetadata = metaResult.metadata
    }

    const body: Record<string, unknown> = {
      text: cleanedText.text.trim(),
      project,
    }
    if (cleanedTitle) body.title = cleanedTitle
    if (cleanedMetadata) body.metadata = cleanedMetadata

    const res = await this.requestJson('/api/memory/save', {
      method: 'POST',
      includeAuth: true,
      body,
      signal,
    })
    if (!res.ok) return res as ClaudeMemResult<ClaudeMemSaveResult>

    if (
      isRecord(res.data) &&
      (res.data.success === false || res.data.saved === false || res.data.ok === false)
    ) {
      return {
        ok: false,
        offline: false,
        status: res.status,
        error: 'Claude-Mem worker refused save request',
        data: { saved: false },
      }
    }

    const id =
      isRecord(res.data) && (typeof res.data.id === 'string' || typeof res.data.id === 'number')
        ? res.data.id
        : undefined

    return {
      ok: true,
      offline: false,
      status: res.status,
      data: { saved: true, ...(id !== undefined ? { id } : {}) },
    }
  }
}

export function createClaudeMemClient(config: ClaudeMemClientConfig = {}): ClaudeMemClient {
  return new ClaudeMemClient(config)
}
