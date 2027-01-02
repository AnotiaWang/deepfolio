import assert from 'node:assert/strict'
import { it } from 'node:test'
import {
  createLongMemoryHistoryProvider,
  recallContextText,
} from '../app/utils/history-longmemory.ts'

it('LongMemory history provider ingests and recalls opt-in memories', async () => {
  const memory = createLongMemoryHistoryProvider()
  try {
    await memory.ingest({ user_id: 'alice', text: 'I prefer TypeScript' })
    const result = await memory.recall({ text: 'What language?', mode: 'strict' })
    assert.match(recallContextText(result), /I prefer TypeScript/)
    assert.ok(Array.isArray(result.items))
  } finally {
    await memory.close()
  }
})

it('LongMemory history provider indexes normalized research history', async () => {
  const memory = createLongMemoryHistoryProvider()
  try {
    const count = await memory.indexHistory(
      {
        items: [
          {
            id: 'thread-1',
            title: 'TypeScript research',
            query: 'Why does Alice prefer TypeScript?',
            breadth: 1,
            depth: 1,
            numQuestions: 1,
            feedback: [],
            learnings: [],
            report: 'Alice prefers TypeScript for typed APIs.',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      },
      'alice',
    )
    assert.equal(count, 1)
    const result = await memory.recall({ text: 'What language does Alice prefer?', mode: 'strict' })
    assert.match(recallContextText(result), /TypeScript/)
  } finally {
    await memory.close()
  }
})
