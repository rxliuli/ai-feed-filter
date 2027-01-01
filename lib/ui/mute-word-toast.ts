import { messager } from '@/lib/message'
import type { UndoMutedWordInput } from '@/lib/rules/muted-words-db'
import { ensureStyleTag } from '@/lib/sites/banner'
import { addToast, TOAST_CONTAINER_STYLES } from './toast'

export interface MuteWordToastPayload {
  kind: 'added' | 'removed' | 'duplicate' | 'error'
  message: string
  detail?: string
  undo?: UndoMutedWordInput
}

export const MUTE_WORD_TOAST_STYLE_ID = 'tf-mute-word-toast-styles'

const DEFAULT_DURATION_MS = 5000
const DUPLICATE_DURATION_MS = 3500
const UNDONE_DURATION_MS = 1800
const SELECTION_SYNC_DEBOUNCE_MS = 80
const SELECTABLE_INPUT_TYPES = new Set(['', 'text', 'search', 'url', 'tel', 'password'])

export function formatMutedWordPreview(word: string, maxLen = 36): string {
  if (word.length <= maxLen) return word
  return `${word.slice(0, maxLen - 1)}…`
}

export function getCurrentSelectionText(): string {
  const active = document.activeElement
  if (
    active instanceof HTMLTextAreaElement ||
    (active instanceof HTMLInputElement && SELECTABLE_INPUT_TYPES.has(active.type))
  ) {
    const start = active.selectionStart
    const end = active.selectionEnd
    if (typeof start === 'number' && typeof end === 'number' && end > start) {
      return active.value.slice(start, end)
    }
  }
  return window.getSelection()?.toString() ?? ''
}

export const MUTE_WORD_TOAST_STYLES =
  TOAST_CONTAINER_STYLES +
  `
.tf-mute-toast {
  pointer-events: auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  background: #18181b;
  color: #f4f4f5;
  border: 1px solid rgba(255, 255, 255, 0.12);
  padding: 10px 14px;
  border-radius: 10px;
  font-size: 13px;
  line-height: 1.4;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
  animation: rx-toast-in 0.2s ease;
  box-sizing: border-box;
}
.tf-mute-toast[data-tf-mute-toast-kind="error"] {
  border-color: rgba(248, 113, 113, 0.45);
}
.tf-mute-toast-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}
.tf-mute-toast-message {
  font-weight: 600;
  color: #fafafa;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tf-mute-toast-detail {
  font-size: 12px;
  color: #a1a1aa;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tf-mute-toast-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.tf-mute-toast-undo {
  background: rgba(99, 102, 241, 0.16);
  border: 1px solid rgba(129, 140, 248, 0.45);
  color: #a5b4fc;
  padding: 4px 10px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 12px;
  font-weight: 600;
  font-family: inherit;
  line-height: 1.3;
  transition: background 0.15s ease, opacity 0.15s ease;
}
.tf-mute-toast-undo:hover:not(:disabled) {
  background: rgba(99, 102, 241, 0.28);
}
.tf-mute-toast-undo:disabled {
  opacity: 0.6;
  cursor: default;
}
@media (max-width: 639px) {
  .tf-mute-toast {
    border-radius: 0;
    border-left: none;
    border-right: none;
    padding: 10px 16px;
  }
}
`

export function showMuteWordToast(
  payload: MuteWordToastPayload,
  onUndo?: (input: UndoMutedWordInput) => Promise<{ undone: boolean }>,
  options?: { durationMs?: number },
): () => void {
  ensureStyleTag(MUTE_WORD_TOAST_STYLE_ID, MUTE_WORD_TOAST_STYLES)

  const toast = document.createElement('div')
  toast.className = 'tf-mute-toast'
  toast.setAttribute('role', 'status')
  toast.setAttribute('aria-live', 'polite')
  toast.setAttribute('translate', 'no')
  toast.setAttribute('data-tf-mute-toast', '1')
  toast.setAttribute('data-tf-mute-toast-kind', payload.kind)

  const body = document.createElement('div')
  body.className = 'tf-mute-toast-body'

  const messageEl = document.createElement('div')
  messageEl.className = 'tf-mute-toast-message'
  messageEl.textContent = payload.message
  body.appendChild(messageEl)

  let detailEl: HTMLDivElement | null = null
  if (payload.detail) {
    detailEl = document.createElement('div')
    detailEl.className = 'tf-mute-toast-detail'
    detailEl.textContent = payload.detail
    body.appendChild(detailEl)
  }

  toast.appendChild(body)

  const durationMs = options?.durationMs ?? (payload.kind === 'duplicate' ? DUPLICATE_DURATION_MS : DEFAULT_DURATION_MS)
  let timer: ReturnType<typeof setTimeout> | null = null
  let dismissed = false

  const rawDismiss = addToast(toast)

  function clearTimer() {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  function dismiss() {
    if (dismissed) return
    dismissed = true
    clearTimer()
    rawDismiss()
  }

  function scheduleDismiss(ms: number) {
    clearTimer()
    if (dismissed) return
    timer = setTimeout(dismiss, ms)
  }

  if (payload.undo && onUndo) {
    const undoInput = payload.undo
    const actions = document.createElement('div')
    actions.className = 'tf-mute-toast-actions'

    const undoBtn = document.createElement('button')
    undoBtn.type = 'button'
    undoBtn.className = 'tf-mute-toast-undo'
    undoBtn.setAttribute('data-tf-mute-toast-undo', '1')
    undoBtn.textContent = 'Undo'
    undoBtn.addEventListener('click', async () => {
      undoBtn.disabled = true
      clearTimer()
      try {
        const res = await onUndo(undoInput)
        if (dismissed) return
        if (res.undone) {
          actions.remove()
          const preview = formatMutedWordPreview(undoInput.word)
          messageEl.textContent = undoInput.kind === 'remute' ? `Muted "${preview}"` : `Removed "${preview}"`
          if (detailEl) {
            detailEl.remove()
            detailEl = null
          }
          scheduleDismiss(UNDONE_DURATION_MS)
        } else {
          dismiss()
        }
      } catch {
        undoBtn.disabled = false
        scheduleDismiss(durationMs)
      }
    })

    actions.appendChild(undoBtn)
    toast.appendChild(actions)
  }

  toast.addEventListener('mouseenter', clearTimer)
  toast.addEventListener('mouseleave', () => scheduleDismiss(durationMs))

  scheduleDismiss(durationMs)
  return dismiss
}

export function registerMuteWordSelectionSync(
  sendSync: (text: string) => void | Promise<void> = (text) =>
    messager.sendMessage('syncMuteWordMenu', { text }).catch(() => {}),
  debounceMs = SELECTION_SYNC_DEBOUNCE_MS,
): () => void {
  let lastSentText = ''
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  let clickSyncTimer: ReturnType<typeof setTimeout> | null = null

  function clearDebounce() {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
  }

  function clearClickSync() {
    if (clickSyncTimer !== null) {
      clearTimeout(clickSyncTimer)
      clickSyncTimer = null
    }
  }

  function syncNow(force = false) {
    clearDebounce()
    clearClickSync()
    const text = getCurrentSelectionText().replace(/\s+/g, ' ').trim()
    if (!force && text === lastSentText) return
    lastSentText = text
    void sendSync(text)
  }

  function handleSelectionChange() {
    clearDebounce()
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      syncNow(false)
    }, debounceMs)
  }

  // Clicking a button like [show] can unhide a display:none element whose Range is still selected;
  // Chrome restores the visual highlight without firing `selectionchange`, so check right after the click settles.
  // Skip clicks inside our own toast (e.g. Undo) so they don't race with undoMuteWord's explicit menu update.
  function handleClick(e: MouseEvent) {
    if (e.target instanceof Element && e.target.closest('[data-tf-mute-toast="1"]')) return
    clearClickSync()
    clickSyncTimer = setTimeout(() => {
      clickSyncTimer = null
      syncNow(false)
    }, 0)
  }

  function handleContextMenu() {
    const text = getCurrentSelectionText().replace(/\s+/g, ' ').trim()
    if (text || text !== lastSentText) {
      syncNow(true)
    }
  }

  function handleVisibilityChange() {
    if (document.visibilityState === 'visible') {
      syncNow(true)
    }
  }

  function handleWindowFocus() {
    if (document.visibilityState === 'visible') {
      syncNow(true)
    }
  }

  document.addEventListener('selectionchange', handleSelectionChange)
  window.addEventListener('click', handleClick, true)
  document.addEventListener('contextmenu', handleContextMenu, true)
  document.addEventListener('visibilitychange', handleVisibilityChange)
  window.addEventListener('focus', handleWindowFocus)

  return () => {
    clearDebounce()
    clearClickSync()
    document.removeEventListener('selectionchange', handleSelectionChange)
    window.removeEventListener('click', handleClick, true)
    document.removeEventListener('contextmenu', handleContextMenu, true)
    document.removeEventListener('visibilitychange', handleVisibilityChange)
    window.removeEventListener('focus', handleWindowFocus)
  }
}

export function registerMuteWordToastListener(): () => void {
  const stopToast = messager.onMessage('showMuteWordToast', ({ data }) => {
    showMuteWordToast(data, (input) => messager.sendMessage('undoMuteWord', input))
  })
  const stopSelectionSync = registerMuteWordSelectionSync()
  return () => {
    stopToast()
    stopSelectionSync()
  }
}
