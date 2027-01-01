import { addToast, TOAST_CONTAINER_STYLES } from '../ui/toast'

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

export interface BlockToastUser {
  userId: string
  username: string
  displayName?: string
  avatarUrl?: string | null
  isBlocking?: boolean
}

export function showBlockToast(user: BlockToastUser, ruleName: string, delay: number, onUndo: () => void): () => void {
  const { username, displayName, avatarUrl } = user

  const toast = document.createElement('div')
  toast.className = 'tf-block-toast'
  toast.setAttribute('translate', 'no')

  const profileLink = document.createElement('a')
  profileLink.className = 'tf-block-toast-profile'
  profileLink.href = `https://x.com/${encodeURIComponent(username)}`
  profileLink.target = '_blank'
  profileLink.rel = 'noopener'

  if (avatarUrl) {
    const avatar = document.createElement('img')
    avatar.className = 'tf-block-toast-avatar'
    avatar.src = avatarUrl
    avatar.alt = displayName || username
    profileLink.appendChild(avatar)
  }

  const name = displayName || `@${username}`
  const nameSpan = document.createElement('span')
  nameSpan.innerHTML = `<strong>${escapeHtml(name)}</strong> <span class="tf-block-toast-username">@${escapeHtml(username)}</span>`
  profileLink.appendChild(nameSpan)
  toast.appendChild(profileLink)

  const ruleSpan = document.createElement('span')
  ruleSpan.className = 'tf-block-toast-rule'
  ruleSpan.textContent = ruleName
  toast.appendChild(ruleSpan)

  const countdownSpan = document.createElement('span')
  countdownSpan.className = 'tf-block-toast-countdown'
  let remaining = Math.ceil(delay / 1000)
  countdownSpan.textContent = `${remaining}s`
  toast.appendChild(countdownSpan)

  const undoBtn = document.createElement('button')
  undoBtn.className = 'tf-block-toast-undo'
  undoBtn.textContent = 'Undo'
  undoBtn.addEventListener('click', () => {
    onUndo()
    dismiss()
  })
  toast.appendChild(undoBtn)

  const interval = setInterval(() => {
    remaining--
    if (remaining <= 0) clearInterval(interval)
    countdownSpan.textContent = `${Math.max(remaining, 0)}s`
  }, 1000)

  const rawDismiss = addToast(toast)

  let dismissed = false
  function dismiss() {
    if (dismissed) return
    dismissed = true
    clearInterval(interval)
    rawDismiss()
  }

  return dismiss
}

export const TOAST_STYLES =
  TOAST_CONTAINER_STYLES +
  `
.tf-block-toast {
  pointer-events: auto;
  display: flex;
  align-items: center;
  gap: 8px;
  background: #1a1a2e;
  color: #e0e0e0;
  padding: 10px 16px;
  border-radius: 8px;
  font-size: 14px;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  box-shadow: 0 4px 12px rgba(0,0,0,0.3);
  animation: rx-toast-in 0.3s ease;
}
.tf-block-toast-profile {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
  text-decoration: none;
  color: inherit;
}
.tf-block-toast-profile:hover {
  text-decoration: underline;
}
.tf-block-toast-avatar {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  flex-shrink: 0;
  object-fit: cover;
}
.tf-block-toast-profile > span {
  overflow: hidden;
  min-width: 0;
}
.tf-block-toast-profile > span strong {
  display: inline;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tf-block-toast-username {
  color: #999;
  font-size: 13px;
}
.tf-block-toast-rule {
  color: #999;
  font-size: 12px;
  flex: 1;
  min-width: 0;
}
.tf-block-toast-countdown {
  color: #999;
  font-variant-numeric: tabular-nums;
  min-width: 24px;
  flex-shrink: 0;
}
.tf-block-toast-undo {
  background: none;
  border: 1px solid #555;
  color: #58a6ff;
  padding: 4px 10px;
  border-radius: 4px;
  cursor: pointer;
  font-size: 13px;
  font-family: inherit;
  transition: background 0.15s;
}
.tf-block-toast-undo:hover {
  background: rgba(88,166,255,0.15);
}
@media (max-width: 639px) {
  .tf-block-toast {
    border-radius: 0;
    padding: 8px 16px;
    white-space: normal;
  }
  .tf-block-toast-undo {
    position: relative;
    min-width: 44px;
    height: 30px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
}
`
