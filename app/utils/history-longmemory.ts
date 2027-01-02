import { normalizeStoredHistory } from './history.ts'
import type { ResearchHistoryItem } from '../types/history.ts'

export type LongMemoryStore = 'sqlite'

export interface LongMemoryHistoryOptions {
  store?: LongMemoryStore
  db_path?: string
  tenant_id?: string
  user_id?: string
}

export interface LongMemoryRecallResult {
  context?: {
    text?: string
  }
  items?: unknown[]
}

type LongMemoryInstance = {
  ingest(input: { user_id: string; text: string }): Promise<unknown>
  recall(input: { text: string; mode: 'strict' }): Promise<LongMemoryRecallResult>
  close(): Promise<void>
}

export interface LongMemoryHistoryProvider {
  ingest(input: { user_id: string; text: string }): Promise<void>
  recall(input: { text: string; mode?: 'strict' }): Promise<LongMemoryRecallResult>
  indexHistory(history: unknown, user_id: string): Promise<number>
  close(): Promise<void>
}

function historyItemText(item: ResearchHistoryItem): string {
  return [item.title, item.query, item.report].filter((part) => part.trim()).join('\n\n')
}

export function recallContextText(result: LongMemoryRecallResult | undefined): string {
  return typeof result?.context?.text === 'string' ? result.context.text : ''
}

export function createLongMemoryHistoryProvider(
  options: LongMemoryHistoryOptions = {},
): LongMemoryHistoryProvider {
  let memoryPromise: Promise<LongMemoryInstance> | undefined

  async function getMemory(): Promise<LongMemoryInstance> {
    if (!memoryPromise) {
      const pending = import('longmemory').then(
        ({ createMemory }) => createMemory(options) as Promise<LongMemoryInstance>,
      )
      memoryPromise = pending
      void pending.catch(() => {
        if (memoryPromise === pending) memoryPromise = undefined
      })
    }
    return memoryPromise
  }

  return {
    async ingest({ user_id, text }) {
      const memory = await getMemory()
      await memory.ingest({ user_id, text })
    },
    async recall({ text, mode = 'strict' }) {
      const memory = await getMemory()
      return memory.recall({ text, mode })
    },
    async indexHistory(history, user_id) {
      const items = normalizeStoredHistory(history).items
      if (!items.length) return 0
      const memory = await getMemory()
      let count = 0
      for (const item of items) {
        const text = historyItemText(item)
        if (!text) continue
        await memory.ingest({ user_id, text })
        count++
      }
      return count
    },
    async close() {
      if (!memoryPromise) return
      const pending = memoryPromise
      memoryPromise = undefined
      const memory = await pending.catch(() => undefined)
      await memory?.close()
    },
  }
}
