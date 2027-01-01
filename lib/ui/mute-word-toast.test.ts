import { afterEach, describe, expect, it, vi } from 'vitest'
import { MUTE_WORD_TOAST_STYLE_ID, registerMuteWordSelectionSync, showMuteWordToast } from './mute-word-toast'
import { removeContainer, TOAST_CONTAINER_ID } from './toast'

afterEach(() => {
  removeContainer()
  document.getElementById(MUTE_WORD_TOAST_STYLE_ID)?.remove()
})

describe('showMuteWordToast', () => {
  it('renders toast safely with textContent and invokes undo callback', async () => {
    const onUndo = vi.fn(async () => ({ undone: true }))

    showMuteWordToast(
      {
        kind: 'added',
        message: 'Muted "<img src=x onerror=alert(1)>"',
        detail: 'Added to Muted Words',
        undo: {
          platform: 'x',
          ruleId: 'muted-words:x',
          word: '<img src=x onerror=alert(1)>',
          restoreDisabled: false,
        },
      },
      onUndo,
      { durationMs: 60_000 },
    )

    expect(document.getElementById(MUTE_WORD_TOAST_STYLE_ID)).not.toBeNull()
    const container = document.getElementById(TOAST_CONTAINER_ID)
    expect(container).not.toBeNull()

    const toastEl = container!.querySelector('[data-tf-mute-toast="1"]')
    expect(toastEl).not.toBeNull()
    expect(toastEl!.querySelector('img')).toBeNull()
    expect(toastEl!.textContent).toContain('<img src=x onerror=alert(1)>')

    const undoBtn = toastEl!.querySelector<HTMLButtonElement>('[data-tf-mute-toast-undo="1"]')
    expect(undoBtn).not.toBeNull()
    undoBtn!.click()

    await vi.waitFor(() => {
      expect(onUndo).toHaveBeenCalledWith({
        platform: 'x',
        ruleId: 'muted-words:x',
        word: '<img src=x onerror=alert(1)>',
        restoreDisabled: false,
      })
      expect(toastEl!.querySelector('[data-tf-mute-toast-undo="1"]')).toBeNull()
      expect(toastEl!.textContent).toContain('Removed "<img src=x onerror=alert(1)>"')
    })
  })

  it('omits Undo button for duplicate and error toasts', () => {
    showMuteWordToast(
      {
        kind: 'duplicate',
        message: '"crypto" is already muted',
        detail: 'In Muted Words',
      },
      undefined,
      { durationMs: 60_000 },
    )

    const toastEl = document.querySelector('[data-tf-mute-toast="1"]')
    expect(toastEl?.getAttribute('data-tf-mute-toast-kind')).toBe('duplicate')
    expect(toastEl?.querySelector('[data-tf-mute-toast-undo="1"]')).toBeNull()
  })

  it('supports remute Undo confirmation for removed words', async () => {
    const onUndo = vi.fn(async () => ({ undone: true }))

    showMuteWordToast(
      {
        kind: 'removed',
        message: 'Removed "crypto"',
        detail: 'From Muted Words',
        undo: {
          kind: 'remute',
          platform: 'x',
          ruleId: 'muted-words:x',
          word: 'crypto',
        },
      },
      onUndo,
      { durationMs: 60_000 },
    )

    const toastEl = document.querySelector('[data-tf-mute-toast="1"]')!
    expect(toastEl.getAttribute('data-tf-mute-toast-kind')).toBe('removed')
    toastEl.querySelector<HTMLButtonElement>('[data-tf-mute-toast-undo="1"]')!.click()

    await vi.waitFor(() => {
      expect(onUndo).toHaveBeenCalledWith({
        kind: 'remute',
        platform: 'x',
        ruleId: 'muted-words:x',
        word: 'crypto',
      })
      expect(toastEl.textContent).toContain('Muted "crypto"')
    })
  })
})

describe('registerMuteWordSelectionSync', () => {
  it('syncs selection changes, skips repeated empty selections, and flushes immediately on contextmenu', async () => {
    const sent: string[] = []
    const el = document.createElement('p')
    el.textContent = 'Hello crypto world'
    document.body.appendChild(el)
    const stop = registerMuteWordSelectionSync((text) => {
      sent.push(text)
    }, 20)

    try {
      // Empty selectionchange should not spam
      document.dispatchEvent(new Event('selectionchange'))
      await new Promise((r) => setTimeout(r, 40))
      expect(sent).toEqual([])

      // Select "crypto"
      const range = document.createRange()
      range.setStart(el.firstChild!, 6)
      range.setEnd(el.firstChild!, 12)
      const sel = window.getSelection()!
      sel.removeAllRanges()
      sel.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
      await vi.waitFor(() => expect(sent).toEqual(['crypto']))

      // Right-click while selected always refreshes (zero cache staleness)
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))
      expect(sent).toEqual(['crypto', 'crypto'])

      // Clear selection → resets once
      sel.removeAllRanges()
      document.dispatchEvent(new Event('selectionchange'))
      await vi.waitFor(() => expect(sent).toEqual(['crypto', 'crypto', '']))
    } finally {
      stop()
      window.getSelection()?.removeAllRanges()
      el.remove()
    }
  })

  it('re-syncs preserved selection after clicking a button that unhides a display:none element', async () => {
    const sent: string[] = []
    const row = document.createElement('div')
    const link = document.createElement('a')
    link.href = '#'
    link.textContent = 'Finding a zero-day RCE'
    row.appendChild(link)
    const showBtn = document.createElement('button')
    showBtn.textContent = '[show]'
    showBtn.addEventListener('click', () => {
      row.style.display = ''
    })
    document.body.append(row, showBtn)

    const stop = registerMuteWordSelectionSync((text) => {
      sent.push(text)
    }, 20)

    try {
      // Select "zero-day"
      const range = document.createRange()
      range.setStart(link.firstChild!, 10)
      range.setEnd(link.firstChild!, 18)
      const sel = window.getSelection()!
      sel.removeAllRanges()
      sel.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
      await vi.waitFor(() => expect(sent).toEqual(['zero-day']))

      // Collapse row (display: none) + switch back to tab (visibilitychange sees empty selection)
      row.style.display = 'none'
      document.dispatchEvent(new Event('visibilitychange'))
      expect(sent).toEqual(['zero-day', ''])

      // Click [show] — restores hidden selection without firing selectionchange
      showBtn.click()
      await vi.waitFor(() => expect(sent).toEqual(['zero-day', '', 'zero-day']))

      // Clicking Undo inside our own toast while collapsing the row must not emit a competing empty sync
      const toast = document.createElement('div')
      toast.setAttribute('data-tf-mute-toast', '1')
      const undoBtn = document.createElement('button')
      undoBtn.addEventListener('click', () => {
        row.style.display = 'none'
      })
      toast.appendChild(undoBtn)
      document.body.appendChild(toast)
      try {
        undoBtn.click()
        await new Promise((r) => setTimeout(r, 30))
        expect(sent).toEqual(['zero-day', '', 'zero-day'])
      } finally {
        toast.remove()
      }
    } finally {
      stop()
      window.getSelection()?.removeAllRanges()
      row.remove()
      showBtn.remove()
    }
  })
})
