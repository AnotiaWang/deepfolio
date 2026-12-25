const ROOT_RELATIVE_BASE = 'https://example.invalid'
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/
const HTTP_SCHEME_PREFIX = /^https?:\/\/[^/\\]/i

export type UmamiScriptTag = {
  defer: true
  src: string
  'data-website-id': string
  'data-tag'?: string
}

export type SeoMetaEntry = { name: string; content: string } | { property: string; content: string }

export type SeoLinkEntry = {
  rel: 'canonical'
  href: string
}

export type SeoHeadMeta = {
  meta: SeoMetaEntry[]
  link: SeoLinkEntry[]
}

export type UmamiEventPayload = Record<string, string | number | boolean>

function hasAuthorityAtSign(absoluteUrl: string): boolean {
  const schemeSep = absoluteUrl.indexOf('://')
  if (schemeSep === -1) return false
  const authority = absoluteUrl.slice(schemeSep + 3).split(/[/?#]/, 1)[0] ?? ''
  return authority.includes('@')
}

function isSafeRootRelativePath(value: string): boolean {
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return false
  try {
    const parsed = new URL(value, ROOT_RELATIVE_BASE)
    return parsed.origin === ROOT_RELATIVE_BASE
  } catch {
    return false
  }
}

function resolvePublicEndpointUrl(value: unknown): string | null {
  if (typeof value !== 'string' || CONTROL_CHAR_PATTERN.test(value)) return null
  const trimmed = value.trim()
  if (!trimmed) return null

  if (trimmed.startsWith('/')) {
    return isSafeRootRelativePath(trimmed) ? trimmed : null
  }

  if (!HTTP_SCHEME_PREFIX.test(trimmed) || hasAuthorityAtSign(trimmed)) return null

  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    if (parsed.username || parsed.password) return null
    return parsed.hostname ? trimmed : null
  } catch {
    return null
  }
}

export function resolveSiteUrl(value: unknown): string | null {
  if (typeof value !== 'string' || CONTROL_CHAR_PATTERN.test(value)) return null
  const trimmed = value.trim()
  if (!trimmed || !HTTP_SCHEME_PREFIX.test(trimmed) || hasAuthorityAtSign(trimmed)) return null
  if (trimmed.includes('?') || trimmed.includes('#')) return null

  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null
    if (!parsed.hostname) return null
    const pathname = parsed.pathname.replace(/\/+$/, '')
    return `${parsed.origin}${pathname}`
  } catch {
    return null
  }
}

export function buildSeoHeadMeta(input: {
  title: string
  description: string
  siteUrl?: unknown
  ogImagePath?: string
}): SeoHeadMeta {
  const normalizedSiteUrl = resolveSiteUrl(input.siteUrl)
  const rawOgPath = typeof input.ogImagePath === 'string' ? input.ogImagePath.trim() : ''
  const ogImagePath =
    rawOgPath && !CONTROL_CHAR_PATTERN.test(rawOgPath) && isSafeRootRelativePath(rawOgPath)
      ? rawOgPath
      : '/og-image.png'

  const meta: SeoMetaEntry[] = [
    { name: 'description', content: input.description },
    { property: 'og:type', content: 'website' },
    { property: 'og:title', content: input.title },
    { property: 'og:description', content: input.description },
    { name: 'twitter:card', content: normalizedSiteUrl ? 'summary_large_image' : 'summary' },
    { name: 'twitter:title', content: input.title },
    { name: 'twitter:description', content: input.description },
  ]

  const link: SeoLinkEntry[] = []

  if (normalizedSiteUrl) {
    const canonicalUrl = `${normalizedSiteUrl}/`
    const ogImageUrl = `${normalizedSiteUrl}${ogImagePath}`
    meta.push(
      { property: 'og:url', content: canonicalUrl },
      { property: 'og:image', content: ogImageUrl },
      { name: 'twitter:image', content: ogImageUrl },
    )
    link.push({ rel: 'canonical', href: canonicalUrl })
  }

  return { meta, link }
}

export function resolveUmamiScriptTag(config: {
  umamiScriptUrl?: unknown
  umamiWebsiteId?: unknown
  version?: string
}): UmamiScriptTag | null {
  const src = resolvePublicEndpointUrl(config.umamiScriptUrl)
  const rawWebsiteId = config.umamiWebsiteId
  if (typeof rawWebsiteId !== 'string' || CONTROL_CHAR_PATTERN.test(rawWebsiteId)) return null
  const websiteId = rawWebsiteId.trim()
  if (!src || !websiteId) return null

  const tag: UmamiScriptTag = {
    defer: true,
    src,
    'data-website-id': websiteId,
  }
  if (typeof config.version === 'string' && !CONTROL_CHAR_PATTERN.test(config.version)) {
    const version = config.version.trim()
    if (version) {
      tag['data-tag'] = version
    }
  }
  return tag
}

export function resolveUpdateCheckUrl(url: unknown): string | null {
  return resolvePublicEndpointUrl(url)
}

export function parseRemoteVersionPayload(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  const version = (payload as { version?: unknown }).version
  if (typeof version !== 'string') return null
  const trimmed = version.trim()
  return trimmed || null
}

export function trackUmamiEvent(eventName: string, payload?: UmamiEventPayload): void {
  const win = (globalThis as { window?: { umami?: { track?: unknown } } }).window
  const umami = win?.umami
  if (typeof umami?.track !== 'function') return
  try {
    const track = umami.track as (name: string, data?: UmamiEventPayload) => unknown
    if (payload && Object.keys(payload).length > 0) {
      track.call(umami, eventName, payload)
    } else {
      track.call(umami, eventName)
    }
  } catch {
    // Analytics must never interrupt user interactions.
  }
}
