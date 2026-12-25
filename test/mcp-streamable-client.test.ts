import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { readToolResult } from '../server/utils/mcp-streamable-client.ts'

describe('readToolResult', () => {
  it('returns structuredContent directly when present', () => {
    const payload = { results: [{ url: 'https://example.com' }] }
    assert.deepEqual(
      readToolResult(
        {
          content: [{ type: 'text', text: 'not valid json' }],
          structuredContent: payload,
        },
        'Test MCP',
      ),
      payload,
    )
  })

  it('parses valid JSON text content when structuredContent is absent', () => {
    assert.deepEqual(
      readToolResult(
        {
          content: [{ type: 'text', text: '{"ok":true,"count":2}' }],
        },
        'Test MCP',
      ),
      { ok: true, count: 2 },
    )
  })

  it('returns undefined when neither structuredContent nor text content exists', () => {
    assert.equal(readToolResult({ content: [] }, 'Test MCP'), undefined)
  })

  it('throws a sanitized error without leaking raw upstream text on malformed JSON', () => {
    const secret = 'tvly-super-secret-upstream-token'
    assert.throws(
      () =>
        readToolResult(
          {
            content: [{ type: 'text', text: `{broken json ${secret}` }],
          },
          'Test MCP',
        ),
      (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.equal(error.message, 'Test MCP returned invalid JSON.')
        assert.equal(error.message.includes(secret), false)
        assert.equal(error.cause, undefined)
        return true
      },
    )
  })

  it('throws a fixed error when the tool result has isError=true', () => {
    assert.throws(
      () =>
        readToolResult(
          {
            isError: true,
            content: [{ type: 'text', text: 'Bearer secret-leak' }],
          },
          'Test MCP',
        ),
      /^Error: Test MCP returned a tool error\.$/,
    )
  })
})
