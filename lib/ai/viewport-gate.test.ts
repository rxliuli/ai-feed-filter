import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createViewportAiGate } from './viewport-gate'

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

describe('createViewportAiGate (real browser IntersectionObserver)', () => {
  let container: HTMLDivElement

  beforeEach(() => {
    document.body.innerHTML = ''
    document.documentElement.scrollTop = 0
    window.scrollTo(0, 0)
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(() => {
    container.remove()
    window.scrollTo(0, 0)
  })

  it('classifies items inside viewport/lookahead and skips far-offscreen items until scrolled near', async () => {
    const eligible: Array<{ id: string; text: string }> = []
    const gate = createViewportAiGate({
      rootMargin: '0px 0px 200px 0px',
      dwellMs: 40,
      onEligible: (id, text) => eligible.push({ id, text }),
    })

    const topItem = document.createElement('div')
    topItem.style.cssText = 'position:absolute; top:20px; left:0; width:200px; height:80px;'
    const farItem = document.createElement('div')
    farItem.style.cssText = 'position:absolute; top:4000px; left:0; width:200px; height:80px;'
    container.style.cssText = 'position:relative; height:5000px;'
    container.append(topItem, farItem)

    gate.track(topItem, 'post-1', 'Visible post text')
    gate.track(farItem, 'post-2', 'Far offscreen post text')

    await sleep(140)
    expect(eligible).toEqual([{ id: 'post-1', text: 'Visible post text' }])

    // Scroll down so farItem enters the 200px lookahead zone
    window.scrollTo(0, 3500)
    await sleep(160)
    expect(eligible).toEqual([
      { id: 'post-1', text: 'Visible post text' },
      { id: 'post-2', text: 'Far offscreen post text' },
    ])

    gate.destroy()
  })

  it('cancels classification if an element leaves the lookahead zone before dwellMs (fast scroll)', async () => {
    const eligible: string[] = []
    const gate = createViewportAiGate({
      rootMargin: '0px 0px 0px 0px',
      dwellMs: 120,
      onEligible: (id) => eligible.push(id),
    })

    const item = document.createElement('div')
    item.style.cssText = 'position:absolute; top:20px; left:0; width:200px; height:80px;'
    container.style.cssText = 'position:relative; height:4000px;'
    container.append(item)

    gate.track(item, 'fast-post', 'Fast scrolled post')
    await sleep(30)
    // Quickly scroll far past before 120ms dwell completes
    window.scrollTo(0, 2500)
    await sleep(180)

    expect(eligible).toEqual([])
    gate.destroy()
  })

  it('defers classification while tab is hidden and triggers on visibilitychange back to visible', async () => {
    let visibility: DocumentVisibilityState = 'hidden'
    const eligible: string[] = []
    const gate = createViewportAiGate({
      rootMargin: '0px 0px 200px 0px',
      dwellMs: 30,
      getVisibilityState: () => visibility,
      onEligible: (id) => eligible.push(id),
    })

    const item = document.createElement('div')
    item.style.cssText = 'position:absolute; top:20px; left:0; width:200px; height:80px;'
    container.append(item)

    gate.track(item, 'bg-post', 'Background tab post')
    await sleep(120)
    expect(eligible).toEqual([])

    visibility = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    await sleep(120)
    expect(eligible).toEqual(['bg-post'])

    gate.destroy()
  })

  it('handles virtual-list DOM recycling by cancelling the old ID and firing the new ID', async () => {
    const eligible: Array<{ id: string; text: string }> = []
    const gate = createViewportAiGate({
      rootMargin: '0px 0px 200px 0px',
      dwellMs: 100,
      onEligible: (id, text) => eligible.push({ id, text }),
    })

    const recycledEl = document.createElement('div')
    recycledEl.style.cssText = 'position:absolute; top:20px; left:0; width:200px; height:80px;'
    container.append(recycledEl)

    gate.track(recycledEl, 'old-tweet', 'Old tweet text')
    await sleep(30)
    // Same DOM element recycled for a new tweet before dwell completes
    gate.track(recycledEl, 'new-tweet', 'New tweet text')
    await sleep(160)

    expect(eligible).toEqual([{ id: 'new-tweet', text: 'New tweet text' }])
    gate.destroy()
  })

  it('uses inViewportDwellMs for visible items and dwellMs for offscreen lookahead items, reporting inViewport flag', async () => {
    const eligible: Array<{ id: string; inViewport: boolean }> = []
    const gate = createViewportAiGate({
      root: document,
      rootMargin: '0px 0px 800px 0px',
      dwellMs: 220,
      inViewportDwellMs: 30,
      onEligible: (id, _text, _el, inViewport) => eligible.push({ id, inViewport }),
    })

    const visibleItem = document.createElement('div')
    visibleItem.style.cssText = 'position:absolute; top:20px; left:0; width:200px; height:80px;'
    const lookaheadItem = document.createElement('div')
    lookaheadItem.style.cssText = `position:absolute; top:${window.innerHeight + 200}px; left:0; width:200px; height:80px;`
    container.style.cssText = `position:relative; height:${window.innerHeight + 1200}px;`
    container.append(visibleItem, lookaheadItem)

    gate.track(visibleItem, 'visible-post', 'Visible post text')
    gate.track(lookaheadItem, 'lookahead-post', 'Lookahead post text')

    // After ~100ms, the in-viewport item has already fired while the offscreen lookahead item is still dwelling
    await sleep(110)
    expect(eligible).toEqual([{ id: 'visible-post', inViewport: true }])

    // After full dwellMs, the lookahead item fires with inViewport=false
    await sleep(220)
    expect(eligible).toEqual([
      { id: 'visible-post', inViewport: true },
      { id: 'lookahead-post', inViewport: false },
    ])

    gate.destroy()
  })
})
