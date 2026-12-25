import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import {
  ApiKeyPool,
  KEY_COOLDOWN_MS,
  getApiKeyPool,
  isTransientError,
  parseApiKeys,
} from '../server/utils/api-key-pool.ts'

let cacheDir: string

beforeEach(() => {
  cacheDir = mkdtempSync(path.join(tmpdir(), 'api-key-pool-test-'))
})

afterEach(() => {
  rmSync(cacheDir, { recursive: true, force: true })
})

const cacheFile = () => path.join(cacheDir, 'keypool_test.json')

describe('ApiKeyPool', () => {
  it('rotates keys and persists fingerprints instead of plaintext keys', async () => {
    const pool = new ApiKeyPool(['secret-one', 'secret-two'], 'test', cacheDir)
    assert.equal(pool.getNextKey(), 'secret-one')
    assert.equal(pool.getNextKey(), 'secret-two')
    assert.equal(pool.getNextKey(), 'secret-one')
    await pool.flush()

    const saved = readFileSync(cacheFile(), 'utf8')
    assert.doesNotMatch(saved, /secret-/)
    assert.equal(JSON.parse(saved).keys.length, 2)
  })

  it('restores disabled keys only while the configured key set is unchanged', async () => {
    const pool = new ApiKeyPool(['secret-one', 'secret-two'], 'test', cacheDir)
    for (let i = 0; i < 5; i++) pool.markKeyError('secret-one')
    await pool.flush()

    const restored = new ApiKeyPool(['secret-two', 'secret-one'], 'test', cacheDir)
    assert.equal(restored.getNextKey(), 'secret-two')
    assert.equal(restored.getNextKey(), 'secret-two')

    const changed = new ApiKeyPool(['secret-one', 'secret-three'], 'test', cacheDir)
    assert.equal(changed.getNextKey(), 'secret-one')
  })

  it('replaces legacy plaintext cache files', async () => {
    writeFileSync(
      cacheFile(),
      JSON.stringify({
        currentIndex: 0,
        keys: [{ key: 'secret-one', active: false, errorCount: 5, maxErrors: 5 }],
      }),
    )
    const pool = new ApiKeyPool(['secret-one'], 'test', cacheDir)
    assert.equal(pool.getNextKey(), 'secret-one')
    await pool.flush()
    assert.doesNotMatch(readFileSync(cacheFile(), 'utf8'), /secret-one/)
  })

  it('does not count aborts or filtered failures against a key', async () => {
    const pool = new ApiKeyPool(['secret-one'], 'test', cacheDir)
    const pageError = Object.assign(new Error('page failed'), { response: { status: 500 } })
    for (let i = 0; i < 6; i++) {
      await assert.rejects(
        pool.withKey(
          async () => {
            throw pageError
          },
          { label: 'Test', isKeyError: () => false },
        ),
      )
    }
    const controller = new AbortController()
    controller.abort()
    for (let i = 0; i < 6; i++) {
      await assert.rejects(
        pool.withKey(
          async () => {
            throw new Error('aborted')
          },
          { label: 'Test', signal: controller.signal },
        ),
      )
    }
    assert.equal(await pool.withKey(async (key) => key, { label: 'Test' }), 'secret-one')

    for (let i = 0; i < 5; i++) {
      await assert.rejects(
        pool.withKey(
          async () => {
            throw new Error('unauthorized')
          },
          { label: 'Test' },
        ),
      )
    }
    await assert.rejects(
      pool.withKey(async (key) => key, { label: 'Test' }),
      /No active Test API keys available/,
    )
    await pool.flush()
  })
  it('retries a disabled key after the cooldown and disables it again on the next failure', async () => {
    let now = 1_000
    const pool = new ApiKeyPool(['secret-one'], 'test', cacheDir, () => now)
    for (let i = 0; i < 5; i++) pool.markKeyError('secret-one')
    assert.equal(pool.getNextKey(), null)

    now += KEY_COOLDOWN_MS - 1
    assert.equal(pool.getNextKey(), null)
    now += 1
    assert.equal(pool.getNextKey(), 'secret-one')

    pool.markKeyError('secret-one')
    assert.equal(pool.getNextKey(), null)
    now += KEY_COOLDOWN_MS
    assert.equal(pool.getNextKey(), 'secret-one')
    pool.markKeySuccess('secret-one')
    for (let i = 0; i < 4; i++) pool.markKeyError('secret-one')
    assert.equal(pool.getNextKey(), 'secret-one')
    await pool.flush()
  })

  it('keeps the cooldown across restarts and revives keys disabled by older versions', async () => {
    let now = 1_000
    const pool = new ApiKeyPool(['secret-one'], 'test', cacheDir, () => now)
    for (let i = 0; i < 5; i++) pool.markKeyError('secret-one')
    await pool.flush()
    assert.equal(new ApiKeyPool(['secret-one'], 'test', cacheDir, () => now).getNextKey(), null)

    const saved = JSON.parse(readFileSync(cacheFile(), 'utf8'))
    delete saved.keys[0].disabledUntil
    writeFileSync(cacheFile(), JSON.stringify(saved))
    const legacy = new ApiKeyPool(['secret-one'], 'test', cacheDir, () => now)
    assert.equal(legacy.getNextKey(), 'secret-one')
    await legacy.flush()
  })

  it('does not count network failures or upstream 5xx against a key by default', async () => {
    const pool = new ApiKeyPool(['secret-one'], 'test', cacheDir)
    const transient = [
      new TypeError('fetch failed'),
      Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
      Object.assign(new Error('bad gateway'), { response: { status: 502 } }),
      new Error('Google PSE Error: HTTP 503', {
        cause: Object.assign(new Error('HTTP 503'), { status: 503 }),
      }),
    ]
    for (let i = 0; i < 2; i++) {
      for (const error of transient) {
        await assert.rejects(
          pool.withKey(
            async () => {
              throw error
            },
            { label: 'Test' },
          ),
        )
      }
    }
    assert.equal(await pool.withKey(async (key) => key, { label: 'Test' }), 'secret-one')
    await pool.flush()
  })

  it('treats auth and quota responses as key errors', () => {
    for (const status of [401, 402, 403, 429]) {
      assert.equal(isTransientError(Object.assign(new Error('x'), { status })), false)
      assert.equal(isTransientError({ response: { status } }), false)
    }
    assert.equal(isTransientError(new Error('unauthorized')), false)
  })

  it('fails over across remaining untried keys once per call on key errors', async () => {
    const pool = new ApiKeyPool(['bad-key', 'good-key'], 'test', cacheDir)
    const tried: string[] = []
    const value = await pool.withKey(
      async (key) => {
        tried.push(key)
        if (key === 'bad-key') throw Object.assign(new Error('unauthorized'), { status: 401 })
        return `ok:${key}`
      },
      { label: 'Test', isKeyError: () => true },
    )
    assert.equal(value, 'ok:good-key')
    assert.deepEqual(tried, ['bad-key', 'good-key'])

    // When every key fails, each active key is tried strictly once even while still active.
    const allBadTried: string[] = []
    await assert.rejects(
      pool.withKey(
        async (key) => {
          allBadTried.push(key)
          throw Object.assign(new Error('forbidden'), { status: 403 })
        },
        { label: 'Test', isKeyError: () => true },
      ),
      /forbidden/,
    )
    assert.deepEqual(allBadTried.sort(), ['bad-key', 'good-key'])
    assert.equal(allBadTried.length, 2)
    await pool.flush()
  })

  it('deduplicates keys in parseApiKeys, constructor, and restore', async () => {
    assert.deepEqual(parseApiKeys('k1, k2, k1, , k2', 'TEST_KEYS'), ['k1', 'k2'])

    const pool = new ApiKeyPool(['dup-one', 'dup-one', 'dup-two'], 'test', cacheDir)
    assert.equal(pool.getNextKey(), 'dup-one')
    assert.equal(pool.getNextKey(), 'dup-two')
    assert.equal(pool.getNextKey(), 'dup-one')
    await pool.flush()

    const saved = JSON.parse(readFileSync(cacheFile(), 'utf8'))
    assert.equal(saved.keys.length, 2)
    // Duplicate entries in persisted state are deduplicated on restore without breaking matching.
    saved.keys.push({ ...saved.keys[0], active: false, errorCount: 5 })
    writeFileSync(cacheFile(), JSON.stringify(saved))
    const restored = new ApiKeyPool(['dup-one', 'dup-two'], 'test', cacheDir)
    assert.deepEqual([restored.getNextKey(), restored.getNextKey()], ['dup-two', 'dup-one'])
    await restored.flush()
  })

  it('keys getApiKeyPool by provider and keyset fingerprint so rotated keys take effect', async () => {
    const first = getApiKeyPool('rotate-test', 'key-a, key-b')
    const sameOrderInvariant = getApiKeyPool('rotate-test', 'key-b, key-a, key-a')
    assert.equal(first, sameOrderInvariant)
    const rotated = getApiKeyPool('rotate-test', 'key-c, key-d')
    assert.notEqual(rotated, first)
    await first.flush()
    await rotated.flush()
  })

  it('persists pool state atomically without leaving temp files behind', async () => {
    const pool = new ApiKeyPool(['atomic-one', 'atomic-two'], 'test', cacheDir)
    pool.markKeyError('atomic-one')
    await pool.flush()
    const files = readdirSync(cacheDir)
    assert.deepEqual(files, ['keypool_test.json'])
    const saved = JSON.parse(readFileSync(cacheFile(), 'utf8'))
    assert.equal(saved.keys[0].errorCount, 1)

    // Negative currentIndex in persisted cache resets safely to 0.
    saved.currentIndex = -3
    writeFileSync(cacheFile(), JSON.stringify(saved))
    const recovered = new ApiKeyPool(['atomic-one', 'atomic-two'], 'test', cacheDir)
    assert.equal(recovered.getNextKey(), 'atomic-one')
    await recovered.flush()
  })

  it('replaces stale provider pool entries and cancels pending persists on key rotation', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const first = getApiKeyPool('rotate-cancel-test', 'old-key-1, old-key-2')
    first.markKeyError('old-key-1')
    const rotated = getApiKeyPool('rotate-cancel-test', 'new-key-1, new-key-2')
    assert.notEqual(rotated, first)
    // Calling again with the original keyset returns a fresh pool because only one entry per provider is kept.
    const replacedAgain = getApiKeyPool('rotate-cancel-test', 'old-key-1, old-key-2')
    assert.notEqual(replacedAgain, first)
    t.mock.timers.tick(2_000)
    await replacedAgain.flush()
    await rotated.flush()
  })
})
