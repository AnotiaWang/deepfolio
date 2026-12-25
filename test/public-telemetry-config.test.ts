import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  parseRemoteVersionPayload,
  resolveUmamiScriptTag,
  resolveUpdateCheckUrl,
} from '~~/shared/utils/public-telemetry'

describe('resolveUmamiScriptTag', () => {
  it('omits script when either or both values are missing, empty, or whitespace', () => {
    assert.equal(resolveUmamiScriptTag({}), null)
    assert.equal(
      resolveUmamiScriptTag({ umamiScriptUrl: '', umamiWebsiteId: '' }),
      null,
    )
    assert.equal(
      resolveUmamiScriptTag({ umamiScriptUrl: '   ', umamiWebsiteId: 'site-123' }),
      null,
    )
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
    assert.equal(
      resolveUmamiScriptTag({ umamiScriptUrl: 123, umamiWebsiteId: 'site-123' }),
      null,
    )
    assert.equal(
      resolveUmamiScriptTag({
        umamiScriptUrl: 'https://umami.example.com/script.js',
        umamiWebsiteId: true,
      }),
      null,
    )
  })

  it('rejects invalid URL schemes, protocol-relative URLs, and credentialed URLs', () => {
    const invalidUrls = [
      'javascript:alert(1)',
      'data:text/javascript,alert(1)',
      'vbscript:msgbox(1)',
      'file:///tmp/script.js',
      '//evil.example.com/script.js',
      '/\\evil.example.com/script.js',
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

describe('parseRemoteVersionPayload', () => {
  it('returns null for null, primitives, arrays, and non-string or empty versions', () => {
    assert.equal(parseRemoteVersionPayload(null), null)
    assert.equal(parseRemoteVersionPayload(undefined), null)
    assert.equal(parseRemoteVersionPayload('2.1.0'), null)
    assert.equal(parseRemoteVersionPayload(210), null)
    assert.equal(parseRemoteVersionPayload(true), null)
    assert.equal(parseRemoteVersionPayload([]), null)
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
