import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import {
  buildSeoHeadMeta,
  parseRemoteVersionPayload,
  resolveSiteUrl,
  resolveUmamiScriptTag,
  resolveUpdateCheckUrl,
  trackUmamiEvent,
} from '~~/shared/utils/public-telemetry'

describe('resolveUmamiScriptTag', () => {
  it('omits script when either or both values are missing, empty, or whitespace', () => {
    assert.equal(resolveUmamiScriptTag({}), null)
    assert.equal(resolveUmamiScriptTag({ umamiScriptUrl: '', umamiWebsiteId: '' }), null)
    assert.equal(resolveUmamiScriptTag({ umamiScriptUrl: '   ', umamiWebsiteId: 'site-123' }), null)
    assert.equal(
      resolveUmamiScriptTag({ umamiScriptUrl: 'https://umami.example.com/script.js' }),
      null,
    )
    assert.equal(
      resolveUmamiScriptTag({
        umamiScriptUrl: 'https://umami.example.com/script.js',
        umamiWebsiteId: '   ',
      }),
      null,
    )
    assert.equal(resolveUmamiScriptTag({ umamiScriptUrl: 123, umamiWebsiteId: 'site-123' }), null)
    assert.equal(
      resolveUmamiScriptTag({
        umamiScriptUrl: 'https://umami.example.com/script.js',
        umamiWebsiteId: true,
      }),
      null,
    )
  })

  it('rejects invalid URL schemes, malformed authority, protocol-relative URLs, credentials, and control chars', () => {
    const invalidUrls = [
      'javascript:alert(1)',
      'data:text/javascript,alert(1)',
      'vbscript:msgbox(1)',
      'file:///tmp/script.js',
      '//evil.example.com/script.js',
      '/\\evil.example.com/script.js',
      'https:example.com/script.js',
      'http:example.com/script.js',
      'https:///:@example.com/script.js',
      'https://///example.com/script.js',
      'https:///\\:@example.com/script.js',
      'https://\\example.com/script.js',
      'https://:@umami.example.com/script.js',
      'https://user@umami.example.com/script.js',
      'https://user:pass@umami.example.com/script.js',
      'umami.example.com/script.js',
      'https://umami.example.com/script.js\nfoo',
    ]

    for (const umamiScriptUrl of invalidUrls) {
      assert.equal(
        resolveUmamiScriptTag({ umamiScriptUrl, umamiWebsiteId: 'site-123' }),
        null,
        `expected rejection for ${JSON.stringify(umamiScriptUrl)}`,
      )
    }

    assert.equal(
      resolveUmamiScriptTag({
        umamiScriptUrl: 'https://umami.example.com/script.js',
        umamiWebsiteId: 'site-123\nfoo',
      }),
      null,
    )
    assert.equal(
      resolveUmamiScriptTag({
        umamiScriptUrl: 'https://umami.example.com/script.js',
        umamiWebsiteId: 'site-123\u0000',
      }),
      null,
    )
  })

  it('emits expected Umami script attributes for valid https, http, and root-relative URLs', () => {
    assert.deepEqual(
      resolveUmamiScriptTag({
        umamiScriptUrl: '  https://umami.example.com/script.js  ',
        umamiWebsiteId: '  8479d775-7ce4-4300-a8bb-6d83b2579e41  ',
        version: '2.0.1',
      }),
      {
        defer: true,
        src: 'https://umami.example.com/script.js',
        'data-website-id': '8479d775-7ce4-4300-a8bb-6d83b2579e41',
        'data-tag': '2.0.1',
      },
    )

    assert.deepEqual(
      resolveUmamiScriptTag({
        umamiScriptUrl: 'http://localhost:3000/script.js',
        umamiWebsiteId: 'local-site',
      }),
      {
        defer: true,
        src: 'http://localhost:3000/script.js',
        'data-website-id': 'local-site',
      },
    )

    assert.deepEqual(
      resolveUmamiScriptTag({
        umamiScriptUrl: '/stats/script.js',
        umamiWebsiteId: 'same-origin-site',
        version: '   ',
      }),
      {
        defer: true,
        src: '/stats/script.js',
        'data-website-id': 'same-origin-site',
      },
    )

    assert.deepEqual(
      resolveUmamiScriptTag({
        umamiScriptUrl: '/stats/script.js',
        umamiWebsiteId: 'same-origin-site',
        version: '2.0.1\nbad',
      }),
      {
        defer: true,
        src: '/stats/script.js',
        'data-website-id': 'same-origin-site',
      },
    )
  })
})

describe('resolveUpdateCheckUrl', () => {
  it('returns null when empty, whitespace, non-string, or invalid', () => {
    const invalid = [
      undefined,
      null,
      false,
      42,
      '',
      '   ',
      'javascript:alert(1)',
      'data:application/json,{}',
      '//evil.example.com/version.json',
      '/\\evil.example.com/version.json',
      'https:example.com/version.json',
      'https:///:@example.com/version.json',
      'https://///example.com/version.json',
      'https:///\\:@example.com/version.json',
      'https://\\example.com/version.json',
      'https://:@example.com/version.json',
      'https://user:pass@example.com/version.json',
      'version.json',
      'https://example.com/version.json\r\n',
    ]

    for (const candidate of invalid) {
      assert.equal(resolveUpdateCheckUrl(candidate), null)
    }
  })

  it('accepts root-relative paths and http/https URLs', () => {
    assert.equal(resolveUpdateCheckUrl('/version.json'), '/version.json')
    assert.equal(resolveUpdateCheckUrl('  /version.json?ts=1  '), '/version.json?ts=1')
    assert.equal(
      resolveUpdateCheckUrl('https://deep-research.example.com/version.json'),
      'https://deep-research.example.com/version.json',
    )
    assert.equal(
      resolveUpdateCheckUrl('http://localhost:3000/version.json'),
      'http://localhost:3000/version.json',
    )
  })
})

describe('resolveSiteUrl', () => {
  it('rejects empty, relative, non-http, credentialed, malformed, query, hash, and control-char values', () => {
    const invalid = [
      undefined,
      null,
      false,
      42,
      '',
      '   ',
      '/subpath',
      '//example.com',
      'example.com',
      'https:example.com',
      'https:///:@example.com',
      'https://///example.com',
      'https:///\\:@example.com',
      'https://\\example.com',
      'javascript:alert(1)',
      'https://user:pass@example.com',
      'https://:@example.com',
      'https://user@example.com',
      'https://example.com?foo=bar',
      'https://example.com?',
      'https://example.com#section',
      'https://example.com#',
      'https://example.com\n',
    ]

    for (const candidate of invalid) {
      assert.equal(resolveSiteUrl(candidate), null, `expected rejection for ${String(candidate)}`)
    }
  })

  it('normalizes valid http/https origins and base paths without trailing slash', () => {
    assert.equal(
      resolveSiteUrl('https://deep-research.example.com'),
      'https://deep-research.example.com',
    )
    assert.equal(
      resolveSiteUrl('  https://deep-research.example.com///  '),
      'https://deep-research.example.com',
    )
    assert.equal(resolveSiteUrl('https://example.com/deepfolio/'), 'https://example.com/deepfolio')
    assert.equal(resolveSiteUrl('http://localhost:3000/'), 'http://localhost:3000')
  })
})

describe('buildSeoHeadMeta', () => {
  it('omits canonical, og:url, og:image, and twitter:image when siteUrl is absent or invalid', () => {
    const head = buildSeoHeadMeta({
      title: 'DeepFolio',
      description: 'Open-source Deep Research Workbench',
      siteUrl: '',
    })

    assert.deepEqual(head.link, [])
    assert.deepEqual(head.meta, [
      { name: 'description', content: 'Open-source Deep Research Workbench' },
      { property: 'og:type', content: 'website' },
      { property: 'og:title', content: 'DeepFolio' },
      { property: 'og:description', content: 'Open-source Deep Research Workbench' },
      { name: 'twitter:card', content: 'summary' },
      { name: 'twitter:title', content: 'DeepFolio' },
      { name: 'twitter:description', content: 'Open-source Deep Research Workbench' },
    ])
    assert.equal(JSON.stringify(head).includes('deep-research.ataw.top'), false)
  })

  it('emits canonical, OG, and summary_large_image Twitter tags when siteUrl is valid', () => {
    const head = buildSeoHeadMeta({
      title: 'DeepFolio',
      description: 'Open-source Deep Research Workbench',
      siteUrl: 'https://research.example.com/',
    })

    assert.deepEqual(head.link, [{ rel: 'canonical', href: 'https://research.example.com/' }])
    assert.deepEqual(head.meta, [
      { name: 'description', content: 'Open-source Deep Research Workbench' },
      { property: 'og:type', content: 'website' },
      { property: 'og:title', content: 'DeepFolio' },
      { property: 'og:description', content: 'Open-source Deep Research Workbench' },
      { name: 'twitter:card', content: 'summary_large_image' },
      { name: 'twitter:title', content: 'DeepFolio' },
      { name: 'twitter:description', content: 'Open-source Deep Research Workbench' },
      { property: 'og:url', content: 'https://research.example.com/' },
      { property: 'og:image', content: 'https://research.example.com/og-image.png' },
      { name: 'twitter:image', content: 'https://research.example.com/og-image.png' },
    ])
  })

  it('falls back to /og-image.png when ogImagePath is not a safe root-relative path', () => {
    const head = buildSeoHeadMeta({
      title: 'DeepFolio',
      description: 'Open-source Deep Research Workbench',
      siteUrl: 'https://research.example.com',
      ogImagePath: '//evil.example.com/x.png',
    })
    assert.ok(
      head.meta.some(
        (entry) =>
          'property' in entry &&
          entry.property === 'og:image' &&
          entry.content === 'https://research.example.com/og-image.png',
      ),
    )
  })
})

describe('parseRemoteVersionPayload', () => {
  it('returns null for null, primitives, arrays, and non-string or empty versions', () => {
    assert.equal(parseRemoteVersionPayload(null), null)
    assert.equal(parseRemoteVersionPayload(undefined), null)
    assert.equal(parseRemoteVersionPayload('2.1.0'), null)
    assert.equal(parseRemoteVersionPayload(210), null)
    assert.equal(parseRemoteVersionPayload(true), null)
    assert.equal(parseRemoteVersionPayload([]), null)
    assert.equal(parseRemoteVersionPayload(Object.assign([], { version: '2.1.0' })), null)
    assert.equal(parseRemoteVersionPayload({}), null)
    assert.equal(parseRemoteVersionPayload({ version: 123 }), null)
    assert.equal(parseRemoteVersionPayload({ version: null }), null)
    assert.equal(parseRemoteVersionPayload({ version: '' }), null)
    assert.equal(parseRemoteVersionPayload({ version: '   ' }), null)
  })

  it('extracts trimmed version strings from valid payload objects', () => {
    assert.equal(parseRemoteVersionPayload({ version: '2.1.0' }), '2.1.0')
    assert.equal(parseRemoteVersionPayload({ version: '  2.1.0-beta.1  ' }), '2.1.0-beta.1')
  })
})

describe('trackUmamiEvent', () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')

  afterEach(() => {
    if (originalWindow) {
      Object.defineProperty(globalThis, 'window', originalWindow)
    } else {
      delete (globalThis as { window?: unknown }).window
    }
  })

  it('is a safe no-op when window or window.umami.track is unavailable', () => {
    delete (globalThis as { window?: unknown }).window
    assert.doesNotThrow(() => trackUmamiEvent('open_settings'))

    Object.defineProperty(globalThis, 'window', { value: {}, configurable: true })
    assert.doesNotThrow(() => trackUmamiEvent('pick_example'))

    Object.defineProperty(globalThis, 'window', {
      value: { umami: { track: 'not-a-fn' } },
      configurable: true,
    })
    assert.doesNotThrow(() => trackUmamiEvent('research_start', { mode: 'client' }))
  })

  it('forwards event name and optional payload to window.umami.track with umami as this and swallows errors', () => {
    const calls: unknown[][] = []
    const umami = {
      tag: 'ctx',
      track(this: { tag?: string }, ...args: unknown[]) {
        assert.equal(this, umami)
        calls.push(args)
      },
    }
    Object.defineProperty(globalThis, 'window', {
      value: { umami },
      configurable: true,
    })

    trackUmamiEvent('open_settings')
    trackUmamiEvent('research_start', { mode: 'server' })
    trackUmamiEvent('report_export', { format: 'markdown' })
    assert.deepEqual(calls, [
      ['open_settings'],
      ['research_start', { mode: 'server' }],
      ['report_export', { format: 'markdown' }],
    ])

    Object.defineProperty(globalThis, 'window', {
      value: {
        umami: {
          track: () => {
            throw new Error('blocked')
          },
        },
      },
      configurable: true,
    })
    assert.doesNotThrow(() => trackUmamiEvent('report_export', { format: 'pdf' }))
  })
})
