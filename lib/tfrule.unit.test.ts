import { describe, it, expect } from 'vitest'
import {
  TFRULE_FORMAT_VERSION,
  exportTfRuleBlob,
  parseTfRuleHeader,
  parseTfRuleStream,
  type TfRuleHeader,
} from './tfrule'

function stringToStream(text: string, byteChunkSize = 17): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text)
  let offset = 0
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close()
        return
      }
      controller.enqueue(bytes.slice(offset, offset + byteChunkSize))
      offset += byteChunkSize
    },
  })
}

describe('tfrule format', () => {
  it('parses a valid header line and rejects invalid headers', () => {
    const header = parseTfRuleHeader(
      JSON.stringify({ v: 1, name: 'My Rule', action: 'hide', condition: 'user.followers < 10' }),
    )
    expect(header.name).toBe('My Rule')
    expect(header.action).toBe('hide')
    expect(header.condition).toBe('user.followers < 10')

    expect(() => parseTfRuleHeader('not json')).toThrow()
    expect(() => parseTfRuleHeader(JSON.stringify({ v: 1 }))).toThrow(/name/i)
    expect(() => parseTfRuleHeader(JSON.stringify({ v: 1, name: 'Bad', condition: 'invalid !!! expr' }))).toThrow(
      /condition/i,
    )
  })

  it('streams header + screen names across arbitrary byte boundaries and normalizes entries', async () => {
    const content = [
      JSON.stringify({ v: TFRULE_FORMAT_VERSION, name: 'Large List', description: 'desc', action: 'block' }),
      '@Alice',
      '  BOB  ',
      '',
      'charlie\r',
      '@Dave',
      'eve',
    ].join('\n')

    const chunks: Array<{ index: number; names: string[] }> = []
    const progressCalls: Array<{ bytes: number; count: number }> = []

    const result = await parseTfRuleStream(stringToStream(content, 11), {
      chunkSize: 2,
      onChunk: async (chunkIndex, names) => {
        chunks.push({ index: chunkIndex, names })
      },
      onProgress: (bytesRead, count) => {
        progressCalls.push({ bytes: bytesRead, count })
      },
    })

    expect(result.header.name).toBe('Large List')
    expect(result.header.description).toBe('desc')
    expect(result.header.action).toBe('block')
    expect(result.screenNameCount).toBe(5)
    expect(chunks).toEqual([
      { index: 0, names: ['alice', 'bob'] },
      { index: 1, names: ['charlie', 'dave'] },
      { index: 2, names: ['eve'] },
    ])
    expect(progressCalls.length).toBeGreaterThan(0)
  })

  it('rejects a rule with neither condition nor any screen names', async () => {
    const content = JSON.stringify({ v: 1, name: 'Empty Rule', action: 'mark' }) + '\n\n'
    await expect(
      parseTfRuleStream(stringToStream(content), {
        onChunk: async () => {},
      }),
    ).rejects.toThrow(/condition or screen names/i)
  })

  it('round-trips exportTfRuleBlob -> parseTfRuleStream cleanly', async () => {
    const header: TfRuleHeader = {
      v: TFRULE_FORMAT_VERSION,
      name: 'Round Trip',
      description: 'Testing round trip',
      action: 'hide',
      condition: 'user.followers < 5',
    }
    const sourceChunks = [
      ['user1', 'user2', 'user3'],
      ['user4', 'user5'],
    ]

    const blob = await exportTfRuleBlob(header, async (emit) => {
      for (const c of sourceChunks) emit(c)
    })

    const received: string[] = []
    const parsed = await parseTfRuleStream(blob.stream(), {
      chunkSize: 2,
      onChunk: async (_idx, names) => {
        received.push(...names)
      },
    })

    expect(parsed.header.name).toBe('Round Trip')
    expect(parsed.header.description).toBe('Testing round trip')
    expect(parsed.header.action).toBe('hide')
    expect(parsed.header.condition).toBe('user.followers < 5')
    expect(parsed.screenNameCount).toBe(5)
    expect(received).toEqual(['user1', 'user2', 'user3', 'user4', 'user5'])
  })
})
