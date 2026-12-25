const ROOT_RELATIVE_BASE = 'https://example.invalid'
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/

export interface UmamiScriptTag {
  defer: true
  src: string
  'data-website-id': string
  'data-tag'?: string
}

function resolvePublicEndpointUrl(value: unknown): string | null {
  if (typeof value !== 'string' || CONTROL_CHAR_PATTERN.test(value)) return null
  const trimmed = value.trim()
  if (!trimmed) return null

  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) return null
    try {
      const parsed = new URL(trimmed, ROOT_RELATIVE_BASE)
      return parsed.origin === ROOT_RELATIVE_BASE ? trimmed : null
    } catch {
      return null
    }
  }

  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    if (parsed.username || parsed.password) return null
    return parsed.hostname ? trimmed : null
  } catch {
    return null
  }
}

export function resolveUmamiScriptTag(config: {
  umamiScriptUrl?: unknown
  umamiWebsiteId?: unknown
  version?: string
}): UmamiScriptTag | null {
  const src = resolvePublicEndpointUrl(config.umamiScriptUrl)
  const websiteId = typeof config.umamiWebsiteId === 'string' ? config.umamiWebsiteId.trim() : ''
  if (!src || !websiteId) return null

  const tag: UmamiScriptTag = {
    defer: true,
    src,
    'data-website-id': websiteId,
  }
  const version = typeof config.version === 'string' ? config.version.trim() : ''
  if (version) {
    tag['data-tag'] = version
  }
  return tag
}

export function resolveUpdateCheckUrl(url: unknown): string | null {
  return resolvePublicEndpointUrl(url)
}

export function parseRemoteVersionPayload(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null
  const version = (payload as { version?: unknown }).version
  if (typeof version !== 'string') return null
  const trimmed = version.trim()
  return trimmed || null
}
