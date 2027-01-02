import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { redactSecrets, toClientErrorMessage } from '../shared/utils/redact.ts'

describe('secret redaction', () => {
  it('scrubs credentials a provider echoes back', () => {
    const message =
      'Incorrect API key provided: Bearer sk-live-9f3a2b1c. Check https://gw.internal/org/acct_8842'
    const redacted = redactSecrets(message)
    assert.ok(!redacted.includes('sk-live-9f3a2b1c'), redacted)
    assert.ok(redacted.includes('https://gw.internal'), 'the gateway URL itself is not a secret')
  })

  it('scrubs keys carried in query strings', () => {
    for (const url of [
      'https://www.googleapis.com/customsearch/v1?key=AIzaSyD-1234567890&cx=abc',
      'https://ydc-index.io/v1/search?query=x&api_key=ydc_live_123456',
      'https://api.example/v1?access_token=tok_live_abcdef',
    ]) {
      assert.ok(!redactSecrets(url).match(/AIzaSyD-|ydc_live_|tok_live_/), url)
    }
  })

  it('scrubs header dumps', () => {
    assert.ok(!redactSecrets('x-api-key: sk-secret-value-1234').includes('sk-secret-value-1234'))
    assert.ok(!redactSecrets('{"x-goog-api-key":"AIzaSyABCDEFGH"}').includes('AIzaSyABCDEFGH'))
  })

  it('scrubs upAPI live and test keys', () => {
    assert.ok(!redactSecrets('Invalid key upapi_live123456789').includes('upapi_live123456789'))
    assert.ok(
      !redactSecrets('Invalid key upapi_test_abcdef12345').includes('upapi_test_abcdef12345'),
    )
  })

  it('scrubs Automatio keys', () => {
    assert.ok(!redactSecrets('Invalid key aut_test_key_123456').includes('aut_test_key_123456'))
  })

  it('scrubs Tavily and Firecrawl keys', () => {
    assert.ok(
      !redactSecrets('Unauthorized tvly-dev-abcdef12345678').includes('tvly-dev-abcdef12345678'),
    )
    assert.ok(!redactSecrets('Rejected fc-1234567890abcdef').includes('fc-1234567890abcdef'))
  })

  it('scrubs JSON and unquoted authorization header echoes', () => {
    assert.equal(
      redactSecrets('{"authorization": "Bearer sk-live-9f3a2b1c"}'),
      '{"authorization": "[redacted]"}',
    )
    assert.equal(
      redactSecrets('{"Authorization":"raw-secret-header-value"}'),
      '{"Authorization":"[redacted]"}',
    )
    assert.equal(
      redactSecrets('{"proxy-authorization": "Basic dXNlcjpwYXNz"}'),
      '{"proxy-authorization": "[redacted]"}',
    )
    assert.equal(redactSecrets('Authorization: Bearer shortkey'), 'Authorization: [redacted]')
    assert.equal(redactSecrets('authorization: rawtok1234'), 'authorization: [redacted]')
  })

  it('scrubs query string key parameters including chained params', () => {
    assert.equal(
      redactSecrets('https://www.googleapis.com/customsearch/v1?cx=abc&key=AIzaSyD-1234567890'),
      'https://www.googleapis.com/customsearch/v1?cx=abc&key=[redacted]',
    )
    assert.equal(
      redactSecrets('https://api.example/v1?apikey=mysecretkey&token=anothertoken&auth=authval'),
      'https://api.example/v1?apikey=[redacted]&token=[redacted]&auth=[redacted]',
    )
  })

  it('leaves ordinary text alone', () => {
    const text = 'The model returned invalid JSON after 3 attempts.'
    assert.equal(redactSecrets(text), text)
    assert.equal(redactSecrets('reauthorization: failed'), 'reauthorization: failed')
    assert.equal(redactSecrets('authorization:\nhello world'), 'authorization:\nhello world')
  })

  it('truncates long text so an upstream body cannot be reflected wholesale', () => {
    const truncated = toClientErrorMessage('x'.repeat(5_000))
    assert.ok(truncated.length <= 501, `length ${truncated.length}`)
    assert.ok(truncated.endsWith('…'))
  })
})
