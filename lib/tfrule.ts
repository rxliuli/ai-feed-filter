import { validate } from './rules/expr'
import type { FilterAction } from './rules/types'
import { isPlatformId, type PlatformId } from './sites/types'

export const TFRULE_FORMAT_VERSION = 1
export const TFRULE_EXTENSION = '.tfrule'

export interface TfRuleHeader {
  v: number
  id?: string
  platform?: PlatformId
  name: string
  description?: string
  action: FilterAction
  condition?: string
}

export function parseTfRuleHeader(line: string): TfRuleHeader {
  const trimmed = line.trim()
  if (!trimmed) {
    throw new Error('Empty .tfrule header line')
  }
  let parsed: any
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    throw new Error('Invalid .tfrule header: first line must be valid JSON')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid .tfrule header: expected a JSON object')
  }
  const name = typeof parsed.name === 'string' ? parsed.name.trim() : ''
  if (!name) {
    throw new Error('Invalid .tfrule header: missing required "name" field')
  }
  const condition =
    typeof parsed.condition === 'string' && parsed.condition.trim() ? parsed.condition.trim() : undefined
  if (condition) {
    const err = validate(condition)
    if (err) throw new Error(`Invalid condition: ${err}`)
  }
  const action: FilterAction = ['mark', 'hide', 'block'].includes(parsed.action) ? parsed.action : 'mark'
  const platform: PlatformId = isPlatformId(parsed.platform) ? parsed.platform : 'x'
  return {
    v: typeof parsed.v === 'number' ? parsed.v : TFRULE_FORMAT_VERSION,
    ...(typeof parsed.id === 'string' && parsed.id.trim() ? { id: parsed.id.trim() } : {}),
    platform,
    name,
    ...(typeof parsed.description === 'string' && parsed.description.trim()
      ? { description: parsed.description.trim() }
      : {}),
    action,
    ...(condition ? { condition } : {}),
  }
}

export interface ParseTfRuleStreamOptions {
  chunkSize?: number
  onHeader?: (header: TfRuleHeader) => void | Promise<void>
  onChunk: (chunkIndex: number, names: string[]) => void | Promise<void>
  onProgress?: (bytesRead: number, count: number) => void
}

export interface ParseTfRuleStreamResult {
  header: TfRuleHeader
  screenNameCount: number
}

/**
 * Stream-parses a `.tfrule` file (line 1 = JSON metadata, lines 2..N = one screen name per line).
 * Constant memory usage even for multi-million-line moderation lists.
 */
export async function parseTfRuleStream(
  stream: ReadableStream<Uint8Array>,
  options: ParseTfRuleStreamOptions,
): Promise<ParseTfRuleStreamResult> {
  const chunkSize = options.chunkSize ?? 50_000
  const reader = stream.getReader()
  const decoder = new TextDecoder('utf-8')

  let bytesRead = 0
  let leftover = ''
  let header: TfRuleHeader | null = null
  let chunkIndex = 0
  let batch: string[] = []
  let totalCount = 0

  async function flushBatch() {
    if (batch.length === 0) return
    const toEmit = batch
    batch = []
    await options.onChunk(chunkIndex++, toEmit)
  }

  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      bytesRead += value.byteLength
      const text = leftover + decoder.decode(value, { stream: true })
      let start = 0
      let newlineIdx = text.indexOf('\n', start)
      while (newlineIdx !== -1) {
        let end = newlineIdx
        if (end > start && text.charCodeAt(end - 1) === 13) end--
        const line = text.slice(start, end)
        start = newlineIdx + 1
        newlineIdx = text.indexOf('\n', start)

        if (!header) {
          if (!line.trim()) continue
          header = parseTfRuleHeader(line)
          await options.onHeader?.(header)
          continue
        }
        const trimmed = line.trim()
        if (!trimmed) continue
        const normalized = trimmed.charCodeAt(0) === 64 ? trimmed.slice(1).toLowerCase() : trimmed.toLowerCase()
        if (!normalized) continue
        batch.push(normalized)
        totalCount++
        if (batch.length >= chunkSize) {
          await flushBatch()
        }
      }
      leftover = text.slice(start)
      options.onProgress?.(bytesRead, totalCount)
    }

    const tail = leftover + decoder.decode()
    if (tail) {
      const line = tail.endsWith('\r') ? tail.slice(0, -1) : tail
      if (!header) {
        if (line.trim()) {
          header = parseTfRuleHeader(line)
          await options.onHeader?.(header)
        }
      } else {
        const trimmed = line.trim()
        if (trimmed) {
          const normalized = trimmed.charCodeAt(0) === 64 ? trimmed.slice(1).toLowerCase() : trimmed.toLowerCase()
          if (normalized) {
            batch.push(normalized)
            totalCount++
          }
        }
      }
    }
    await flushBatch()
    options.onProgress?.(bytesRead, totalCount)
  } finally {
    reader.releaseLock()
  }

  if (!header) {
    throw new Error('Invalid .tfrule file: empty file')
  }
  const resolvedHeader: TfRuleHeader = header
  if (!resolvedHeader.condition && totalCount === 0) {
    throw new Error('Rule must have at least a condition or screen names')
  }

  return { header: resolvedHeader, screenNameCount: totalCount }
}

/**
 * Builds a `.tfrule` Blob by streaming screen-name chunks without concatenating a giant string.
 */
export async function exportTfRuleBlob(
  header: TfRuleHeader,
  forEachChunk: (emit: (names: string[]) => void) => Promise<void>,
): Promise<Blob> {
  const parts: BlobPart[] = [JSON.stringify(header) + '\n']
  await forEachChunk((names) => {
    if (names.length > 0) {
      parts.push(names.join('\n') + '\n')
    }
  })
  return new Blob(parts, { type: 'text/plain;charset=utf-8' })
}
