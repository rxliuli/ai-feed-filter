const PENDING_SIDEPANEL_TAB_KEY = 'tf:pending-sidepanel-tab'
const PENDING_TAB_TTL_MS = 10_000

interface PendingSidePanelTabPayload {
  tab?: unknown
  ts?: unknown
}

function parsePendingTab(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null
  const parsed = value as PendingSidePanelTabPayload
  if (typeof parsed.tab !== 'string' || typeof parsed.ts !== 'number') return null
  if (Date.now() - parsed.ts > PENDING_TAB_TTL_MS) return null
  return parsed.tab
}

export function isSidePanelSurface(): boolean {
  return (
    document.documentElement.dataset.surface === 'sidepanel' ||
    window.location.pathname.toLowerCase().includes('sidepanel')
  )
}

export function canOpenSidePanel(): boolean {
  return typeof (browser as any).sidePanel?.open === 'function'
}

export async function setPendingSidePanelTab(tab: string): Promise<void> {
  try {
    await browser.storage.local.set({
      [PENDING_SIDEPANEL_TAB_KEY]: { tab, ts: Date.now() },
    })
  } catch {
    // ignore storage errors
  }
}

export async function consumePendingSidePanelTab(): Promise<string | null> {
  try {
    const result = await browser.storage.local.get(PENDING_SIDEPANEL_TAB_KEY)
    const raw = result[PENDING_SIDEPANEL_TAB_KEY]
    if (!raw) return null
    await browser.storage.local.remove(PENDING_SIDEPANEL_TAB_KEY)
    return parsePendingTab(raw)
  } catch {
    return null
  }
}

export function subscribePendingSidePanelTab(onTab: (tab: string) => void): () => void {
  const onChanged = (changes: Record<string, { newValue?: unknown }>, areaName: string) => {
    if (areaName !== 'local') return
    const change = changes[PENDING_SIDEPANEL_TAB_KEY]
    if (!change?.newValue) return
    const tab = parsePendingTab(change.newValue)
    if (!tab) return
    void browser.storage.local.remove(PENDING_SIDEPANEL_TAB_KEY).catch(() => {})
    onTab(tab)
  }
  browser.storage.onChanged.addListener(onChanged)
  return () => browser.storage.onChanged.removeListener(onChanged)
}

/**
 * Open the extension Side Panel (preserving the target tab) and close the
 * current Options tab when another tab exists in the same window.
 */
export async function switchToSidePanel(targetTab?: string): Promise<boolean> {
  const sidePanelApi = (browser as any).sidePanel
  if (!sidePanelApi?.open) {
    return false
  }
  const [win] = await Promise.all([
    browser.windows.getCurrent(),
    targetTab ? setPendingSidePanelTab(targetTab) : Promise.resolve(),
  ])
  if (win?.id === undefined) {
    return false
  }
  await sidePanelApi.open({ windowId: win.id })

  const currentTab = await browser.tabs.getCurrent().catch(() => undefined)
  if (currentTab?.id !== undefined && currentTab.windowId !== undefined) {
    const tabs = await browser.tabs.query({ windowId: currentTab.windowId }).catch(() => [])
    // Avoid closing the last tab in the window (which would close the browser window and side panel)
    if (tabs.length > 1) {
      await browser.tabs.remove(currentTab.id).catch(() => {})
    }
  } else {
    window.close()
  }
  return true
}
