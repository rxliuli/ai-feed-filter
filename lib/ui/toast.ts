export const TOAST_CONTAINER_ID = 'rx-toast-container'
const MAX_VISIBLE = 3

export function getOrCreateContainer(): HTMLElement {
  let container = document.getElementById(TOAST_CONTAINER_ID)
  if (!container) {
    container = document.createElement('div')
    container.id = TOAST_CONTAINER_ID
    container.setAttribute('translate', 'no')
    if (document.body) {
      document.body.appendChild(container)
    } else {
      const el = container
      document.addEventListener('DOMContentLoaded', () => document.body.appendChild(el), { once: true })
    }
  }
  return container
}

export function addToast(el: HTMLElement): () => void {
  const container = getOrCreateContainer()

  while (container.children.length >= MAX_VISIBLE) {
    container.lastElementChild?.remove()
  }

  container.prepend(el)

  let dismissed = false
  return function dismiss() {
    if (dismissed) return
    dismissed = true
    el.remove()
  }
}

export function removeContainer(): void {
  document.getElementById(TOAST_CONTAINER_ID)?.remove()
}

export const TOAST_CONTAINER_STYLES = `
#${TOAST_CONTAINER_ID} {
  position: fixed;
  bottom: 24px;
  right: 24px;
  z-index: 10000;
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 420px;
  pointer-events: none;
}
@media (max-width: 639px) {
  #${TOAST_CONTAINER_ID} {
    bottom: 0;
    right: 0;
    left: 0;
    width: 100%;
    align-items: stretch;
    gap: 0;
  }
}
@keyframes rx-toast-in {
  from { opacity: 0; transform: translateY(16px); }
  to { opacity: 1; transform: translateY(0); }
}
`
