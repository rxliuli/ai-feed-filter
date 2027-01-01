import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createAiBatchQueue } from './batch-queue'
import type { AiTweetInput } from './types'

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

describe('createAiBatchQueue (real browser IntersectionObserver)', () => {
  let container: HTMLDivElement

  beforeEach(() => {
    document.body.innerHTML = ''
    document.documentElement.scrollTop = 0
    window.scrollTo(0, 0)
    container = document.createElement('div')
    container.style.cssText = 'position:relative; height:5000px;'
    document.body.appendChild(container)
  })

  afterEach(() => {
    container.remove()
    window.scrollTo(0, 0)
  })

  function makeEl(topPx: number): HTMLDivElement {
    const el = document.createElement('div')
    el.style.cssText = `position:absolute; top:${topPx}px; left:0; width:200px; height:80px;`
    container.appendChild(el)
    return el
  }

  it('buffers far-offscreen lookahead items until lookaheadMinBatchSize is reached instead of flushing 1-2 items', async () => {
    const batches: AiTweetInput[][] = []
    const q = createAiBatchQueue({
      isActive: () => true,
      lookaheadMinBatchSize: 4,
      flushDelayMs: 40,
      urgentFlushDelayMs: 25,
      nearViewportRootMargin: '0px 0px 200px 0px',
      onFlush: async (batch) => {
        batches.push(batch)
      },
    })

    // Enqueue 3 far-offscreen items (below viewport + 200px)
    const farY = window.innerHeight + 800
    q.enqueue('far-1', 't1', makeEl(farY), false)
    q.enqueue('far-2', 't2', makeEl(farY + 120), false)
    q.enqueue('far-3', 't3', makeEl(farY + 240), false)

    await sleep(120)
    expect(batches).toHaveLength(0)

    // 4th lookahead item crosses lookaheadMinBatchSize -> flushes all 4 together
    q.enqueue('far-4', 't4', makeEl(farY + 360), false)
    await sleep(100)
    expect(batches).toHaveLength(1)
    expect(batches[0]!.map((b) => b.id)).toEqual(['far-1', 'far-2', 'far-3', 'far-4'])

    q.destroy()
  })

  it('promotes buffered off-screen lookahead items to urgent as soon as one scrolls into near-viewport', async () => {
    const batches: AiTweetInput[][] = []
    const q = createAiBatchQueue({
      root: document,
      isActive: () => true,
      lookaheadMinBatchSize: 6,
      flushDelayMs: 80,
      urgentFlushDelayMs: 30,
      nearViewportRootMargin: '0px 0px 250px 0px',
      onFlush: async (batch) => {
        batches.push(batch)
      },
    })

    const el1 = makeEl(window.innerHeight + 900)
    const el2 = makeEl(window.innerHeight + 1100)
    q.enqueue('scroll-1', 's1', el1, false)
    q.enqueue('scroll-2', 's2', el2, false)

    await sleep(100)
    expect(batches).toHaveLength(0)

    // Scroll so el1 enters within 250px of viewport -> promotes and flushes both buffered items
    window.scrollTo(0, 800)
    await sleep(120)
    expect(batches).toHaveLength(1)
    expect(batches[0]!.map((b) => b.id)).toEqual(['scroll-1', 'scroll-2'])

    q.destroy()
  })

  it('does NOT preempt a pending debounce timer in finally when an in-flight batch finishes', async () => {
    const flushTimestamps: Array<{ t: number; ids: string[] }> = []
    let releaseFirst!: () => void
    const firstDone = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const t0 = performance.now()

    const q = createAiBatchQueue({
      isActive: () => true,
      lookaheadMinBatchSize: 2,
      flushDelayMs: 120,
      urgentFlushDelayMs: 30,
      maxConcurrentBatches: 1,
      nearViewportRootMargin: '0px 0px 200px 0px',
      onFlush: async (batch) => {
        flushTimestamps.push({ t: performance.now() - t0, ids: batch.map((b) => b.id) })
        if (flushTimestamps.length === 1) {
          await firstDone
        }
      },
    })

    // Trigger batch #1 (urgent)
    q.enqueue('u1', 'u1', makeEl(20), true)
    await sleep(60)
    expect(flushTimestamps).toHaveLength(1)

    // While batch #1 is in flight, enqueue 2 off-screen lookahead items -> starts 120ms timer
    const farY = window.innerHeight + 800
    q.enqueue('f1', 'f1', makeEl(farY), false)
    q.enqueue('f2', 'f2', makeEl(farY + 100), false)

    // Finish batch #1 immediately (only ~10ms into the 120ms timer)
    await sleep(10)
    releaseFirst()
    await sleep(25)

    // Must NOT have flushed early at 0ms in `finally`!
    expect(flushTimestamps).toHaveLength(1)

    // Another item arrives before the 120ms timer fires -> coalesces into the SAME batch #2
    q.enqueue('f3', 'f3', makeEl(farY + 200), false)
    await sleep(150)

    expect(flushTimestamps).toHaveLength(2)
    expect(flushTimestamps[1]!.ids).toEqual(['f1', 'f2', 'f3'])

    q.destroy()
  })

  it('drains deferred flush cleanly in finally if a debounce timer expired while a batch was still in flight', async () => {
    const batches: string[][] = []
    let releaseFirst!: () => void
    const firstDone = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })

    const q = createAiBatchQueue({
      isActive: () => true,
      urgentFlushDelayMs: 25,
      maxConcurrentBatches: 1,
      onFlush: async (batch) => {
        batches.push(batch.map((b) => b.id))
        if (batches.length === 1) {
          await firstDone
        }
      },
    })

    q.enqueue('a1', 'a1', makeEl(20), true)
    await sleep(50)
    expect(batches).toEqual([['a1']])

    // Enqueue urgent a2 while a1 is still in flight and let its 25ms timer expire
    q.enqueue('a2', 'a2', makeEl(60), true)
    await sleep(60)
    // Concurrency is 1, so a2 must wait until a1 finishes
    expect(batches).toEqual([['a1']])

    // Release a1 -> deferred flush drains a2 immediately
    releaseFirst()
    await sleep(30)
    expect(batches).toEqual([['a1'], ['a2']])

    q.destroy()
  })
})
