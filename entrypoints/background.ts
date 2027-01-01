import { messager, type ChangeType, type RulePreviewInput } from '@/lib/message'
import {
  addBlockLog,
  cleanupBlockLogs,
  cleanupExpiredAiScoreCache,
  getActiveRulesForContentScript,
  getObserverId,
  getSignalCacheEntries,
  getSignalCacheEntry,
  getStats,
  getTwitterRateLimitState,
  incrementSiteStats,
  migrateRuleStorage,
  setConfirmedSignal,
  setSignalCacheBatch,
  setTwitterRateLimitState,
  setUnconfirmedSignal,
} from '@/lib/db'
import { importLegacySignalCacheChunk, importLegacySnapshot } from '@/lib/legacy-migration'
import { getFilterEnabled, isLegacyMigrated, isPlatformEnabled, setCachedTwitterAccount } from '@/lib/settings'
import { getActivePlatformUrlPatterns, PLATFORM_META } from '@/lib/sites/types'
import { broadcastExtensionChange } from '@/lib/storage'
import { syncRules } from '@/lib/sync'
import { getSignal, getSignalsBatch, submitSignal, submitSignalsBatch } from '@/lib/api/filter-server'
import { addTopicNegativeExample, getAiContentConfig, getAiSettings, incrementAiTopicMatches } from '@/lib/ai/settings'
import { classifyBatchInBackground, reportAiFeedbackInBackground, resetAiUpstreamBackoff } from '@/lib/ai/provider'
import { detectPlatformFromUrl, saveRecentPlatformSamples } from '@/lib/ask-ai/samples'
import { setPendingSidePanelTab } from '@/entrypoints/ui/utils/surface'
import { isWordMuted, toggleMutedWord, undoMutedWord, type ToggleMutedWordResult } from '@/lib/rules/muted-words-db'
import { formatMutedWordPreview, type MuteWordToastPayload } from '@/lib/ui/mute-word-toast'
import { hasFilteredAction, reviewPrompt } from '@/lib/review'

async function broadcastToSupportedTabs(type: ChangeType): Promise<void> {
  if (type === 'stats') return
  try {
    const tabs = await browser.tabs.query({ url: getActivePlatformUrlPatterns() })
    await Promise.all(
      tabs.map(async (tab) => {
        if (!tab.id) return
        try {
          await messager.sendMessage('dataChanged', type, tab.id)
        } catch {
          // Tab might not have content script ready
        }
      }),
    )
  } catch {
    // Ignore tabs query errors
  }
}

function buildMuteWordToastPayload(result: ToggleMutedWordResult, pausedHint?: string): MuteWordToastPayload {
  if (result.status === 'invalid') {
    return {
      kind: 'error',
      message: result.message,
    }
  }

  const preview = formatMutedWordPreview(result.word)
  if (result.status === 'removed') {
    return {
      kind: 'removed',
      message: `Removed "${preview}"`,
      detail: `From ${result.ruleName}`,
      undo: {
        kind: 'remute',
        platform: result.platform,
        ruleId: result.ruleId,
        word: result.word,
        restoreRule: result.restorableRule,
      },
    }
  }

  if (result.status === 'duplicate') {
    if (result.reEnabledRule) {
      return {
        kind: 'duplicate',
        message: `Re-enabled "${result.ruleName}"`,
        detail: pausedHint ? `"${preview}" is already muted (${pausedHint})` : `"${preview}" is already muted`,
      }
    }
    return {
      kind: 'duplicate',
      message: `"${preview}" is already muted`,
      detail: pausedHint ? `In ${result.ruleName} (${pausedHint})` : `In ${result.ruleName}`,
    }
  }

  const baseDetail = result.reEnabledRule ? `Re-enabled "${result.ruleName}"` : `Added to ${result.ruleName}`
  return {
    kind: 'added',
    message: `Muted "${preview}"`,
    detail: pausedHint ? `${baseDetail} (${pausedHint})` : baseDetail,
    undo: {
      kind: 'unmute',
      platform: result.platform,
      ruleId: result.ruleId,
      word: result.word,
      restoreDisabled: result.reEnabledRule,
    },
  }
}

export default defineBackground(() => {
  const OPEN_SIDE_PANEL_MENU_ID = 'twitter-filter-open-side-panel'
  const MUTE_WORD_MENU_ID = 'twitter-filter-mute-word'
  const MUTE_WORD_ADD_TITLE = 'Mute "%s"'
  const MUTE_WORD_REMOVE_TITLE = 'Unmute "%s"'

  function configureSidePanelBehavior() {
    const sidePanelApi = (browser as any).sidePanel
    if (sidePanelApi?.setPanelBehavior) {
      // Explicitly disable opening side panel on action click so upgrades clear any persisted `true`
      sidePanelApi.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {})
    }
  }

  function createContextMenuItem(properties: Parameters<typeof browser.contextMenus.create>[0]): Promise<void> {
    return new Promise((resolve) => {
      browser.contextMenus.create(properties, () => {
        void (browser.runtime as any)?.lastError
        resolve()
      })
    })
  }

  function updateMuteWordMenuTitle(isMuted: boolean): Promise<void> {
    if (!browser.contextMenus) return Promise.resolve()
    const title = isMuted ? MUTE_WORD_REMOVE_TITLE : MUTE_WORD_ADD_TITLE
    return new Promise((resolve) => {
      browser.contextMenus.update(MUTE_WORD_MENU_ID, { title }, () => {
        void (browser.runtime as any)?.lastError
        resolve()
      })
    })
  }

  let contextMenuSyncPromise: Promise<void> = Promise.resolve()
  let menusRegisteredInSession = false
  let muteMenuSyncSeq = 0

  function registerContextMenus(force = false): Promise<void> {
    contextMenuSyncPromise = contextMenuSyncPromise.then(async () => {
      if (!browser.contextMenus) return
      if (menusRegisteredInSession && !force) return
      try {
        await browser.contextMenus.removeAll()
        const sidePanelApi = (browser as any).sidePanel
        if (sidePanelApi?.open) {
          await createContextMenuItem({
            id: OPEN_SIDE_PANEL_MENU_ID,
            title: 'Ask AI: Open Side Panel',
            contexts: ['action'],
          })
        }
        await createContextMenuItem({
          id: MUTE_WORD_MENU_ID,
          title: MUTE_WORD_ADD_TITLE,
          contexts: ['selection'],
          documentUrlPatterns: getActivePlatformUrlPatterns(),
        })
        menusRegisteredInSession = true
      } catch {
        // Ignore if contextMenus API is unavailable in this environment
      }
    })
    return contextMenuSyncPromise
  }

  async function syncMuteWordMenuForSelection(url: string | undefined, selectionText: string): Promise<boolean> {
    const seq = ++muteMenuSyncSeq
    const platform = detectPlatformFromUrl(url)
    if (!platform || !selectionText.trim()) {
      if (seq === muteMenuSyncSeq) {
        await updateMuteWordMenuTitle(false)
      }
      return false
    }

    await ensureMigrated()
    const muted = await isWordMuted(platform, selectionText)
    if (seq === muteMenuSyncSeq) {
      await updateMuteWordMenuTitle(muted)
    }
    return muted
  }

  async function handleMuteWordContextMenuClick(
    info: { selectionText?: string; pageUrl?: string },
    tab?: { id?: number; url?: string },
  ): Promise<void> {
    const platform = detectPlatformFromUrl(info.pageUrl ?? tab?.url)
    if (!platform) return

    await ensureMigrated()
    const result = await toggleMutedWord(platform, info.selectionText ?? '')

    if (
      result.status === 'added' ||
      result.status === 'removed' ||
      (result.status === 'duplicate' && result.reEnabledRule)
    ) {
      muteMenuSyncSeq++
      await updateMuteWordMenuTitle(result.status !== 'removed')
      broadcastExtensionChange('rules')
      await broadcastToSupportedTabs('rules')
    }

    if (tab?.id === undefined) return

    let pausedHint: string | undefined
    if (result.status === 'added' || result.status === 'duplicate') {
      const [globalEnabled, platformEnabled] = await Promise.all([getFilterEnabled(), isPlatformEnabled(platform)])
      if (!globalEnabled) {
        pausedHint = 'filtering is paused'
      } else if (!platformEnabled) {
        pausedHint = `paused on ${PLATFORM_META[platform].shortName}`
      }
    }

    const payload = buildMuteWordToastPayload(result, pausedHint)
    try {
      await messager.sendMessage('showMuteWordToast', payload, tab.id)
    } catch {
      // Tab may not have an active content script yet (e.g., pre-install open tab)
    }
  }

  // Ensure action click defaults to opening Options page across upgrades
  configureSidePanelBehavior()

  // Single-flight SW-lifetime migration guard (avoids redundant IDB reads across concurrent tabs)
  let swMigrationPromise: Promise<void> | null = null
  function ensureMigrated(): Promise<void> {
    if (!swMigrationPromise) {
      swMigrationPromise = migrateRuleStorage().catch((err) => {
        swMigrationPromise = null
        throw err
      })
    }
    return swMigrationPromise
  }

  // Throttle periodic local IDB cleanups to at most once per hour instead of every tab load
  const CLEANUP_INTERVAL_MS = 60 * 60_000
  let lastCleanupAt = 0
  function maybeRunPeriodicCleanup() {
    const now = Date.now()
    if (now - lastCleanupAt < CLEANUP_INTERVAL_MS) return
    lastCleanupAt = now
    cleanupBlockLogs(30).catch(() => {})
    cleanupExpiredAiScoreCache().catch(() => {})
  }

  // Run migrations & register context menus on install/update
  browser.runtime.onInstalled.addListener(async () => {
    if (import.meta.env.DEV) {
      // await browser.runtime.openOptionsPage()
    }
    configureSidePanelBehavior()
    await registerContextMenus(true)
    await ensureMigrated()
    await reviewPrompt.ensureInstalled()
  })

  browser.runtime.onStartup?.addListener(() => {
    void registerContextMenus(false)
    void reviewPrompt.ensureInstalled()
  })

  browser.contextMenus?.onClicked.addListener((info, tab) => {
    if (info.menuItemId === MUTE_WORD_MENU_ID) {
      void handleMuteWordContextMenuClick(info, tab)
      return
    }
    if (info.menuItemId !== OPEN_SIDE_PANEL_MENU_ID) return
    const sidePanelApi = (browser as any).sidePanel
    if (!sidePanelApi?.open) {
      browser.runtime.openOptionsPage()
      return
    }
    // Write pending tab without awaiting before sidePanel.open() so user gesture is preserved
    void setPendingSidePanelTab('ask-ai')
    if (tab?.id !== undefined) {
      sidePanelApi.open({ tabId: tab.id }).catch(() => {
        if (tab.windowId !== undefined) {
          sidePanelApi.open({ windowId: tab.windowId }).catch(() => {})
        }
      })
    } else if (tab?.windowId !== undefined) {
      sidePanelApi.open({ windowId: tab.windowId }).catch(() => {})
    }
  })

  // Firefox native dynamic menu update right before showing the menu
  const firefoxMenusApi = (browser as any).menus
  if (firefoxMenusApi?.onShown?.addListener && firefoxMenusApi?.refresh) {
    firefoxMenusApi.onShown.addListener(
      async (info: { selectionText?: string; pageUrl?: string }, tab?: { url?: string }) => {
        if (!info.selectionText) return
        await syncMuteWordMenuForSelection(info.pageUrl ?? tab?.url, info.selectionText)
        try {
          firefoxMenusApi.refresh()
        } catch {
          // Non-fatal
        }
      },
    )
  }

  messager.onMessage('syncMuteWordMenu', async ({ data, sender }) => {
    if (sender.tab && sender.tab.active === false) return
    await syncMuteWordMenuForSelection(sender.tab?.url, data.text)
  })

  messager.onMessage('undoMuteWord', async ({ data }) => {
    await ensureMigrated()
    const res = await undoMutedWord(data)
    if (res.undone) {
      muteMenuSyncSeq++
      await updateMuteWordMenuTitle(data.kind === 'remute')
      broadcastExtensionChange('rules')
      await broadcastToSupportedTabs('rules')
    }
    return { undone: res.undone }
  })

  // Open Options page when clicking the extension action icon
  browser.action.onClicked.addListener(() => {
    browser.runtime.openOptionsPage()
  })

  // Legacy x.com IDB migration (strictly read-only snapshot imported into extension IDB)
  messager.onMessage('isLegacyMigrated', () => isLegacyMigrated())
  messager.onMessage('importLegacyData', async ({ data }) => {
    const summary = await importLegacySnapshot(data)
    if (summary.hadLegacyDb) {
      broadcastExtensionChange('rules')
      broadcastExtensionChange('stats')
    }
    return summary
  })
  messager.onMessage('importLegacySignalCacheChunk', ({ data }) => importLegacySignalCacheChunk(data))

  // Extension-origin DB & settings RPCs for content script
  messager.onMessage('getInitData', async ({ data }) => {
    const platform = data ?? 'x'
    await ensureMigrated()
    const [rules, stats, globalEnabled, platformEnabled, aiConfig, legacyMigrated] = await Promise.all([
      getActiveRulesForContentScript(platform),
      getStats(),
      getFilterEnabled(),
      isPlatformEnabled(platform),
      getAiContentConfig(),
      isLegacyMigrated(),
    ])
    maybeRunPeriodicCleanup()
    return { rules, stats, enabled: globalEnabled && platformEnabled, aiConfig, legacyMigrated }
  })

  messager.onMessage('getMergedRules', async ({ data }) => {
    const platform = data ?? 'x'
    await ensureMigrated()
    return getActiveRulesForContentScript(platform)
  })

  messager.onMessage('getFilterEnabled', async ({ data }) => {
    const [globalEnabled, platformEnabled] = await Promise.all([
      getFilterEnabled(),
      data ? isPlatformEnabled(data) : Promise.resolve(true),
    ])
    return globalEnabled && platformEnabled
  })

  messager.onMessage('incrementSiteStats', async ({ data }) => {
    await incrementSiteStats(data.platform, data.delta, data.ruleDeltas)
    if (hasFilteredAction(data.delta)) {
      void reviewPrompt.recordAction()
    }
    broadcastExtensionChange('stats')
  })

  messager.onMessage('addBlockLog', async ({ data }) => {
    await addBlockLog(data)
    broadcastExtensionChange('stats')
  })

  // Community signal local cache & rate limit
  messager.onMessage('getSignalCacheEntry', ({ data }) => getSignalCacheEntry(data))
  messager.onMessage('getSignalCacheEntries', ({ data }) => getSignalCacheEntries(data))
  messager.onMessage('setConfirmedSignal', ({ data }) => setConfirmedSignal(data.accountId, data.signal))
  messager.onMessage('setUnconfirmedSignal', ({ data }) => setUnconfirmedSignal(data))
  messager.onMessage('setSignalCacheBatch', ({ data }) => setSignalCacheBatch(data))
  messager.onMessage('getTwitterRateLimitState', () => getTwitterRateLimitState())
  messager.onMessage('setTwitterRateLimitState', ({ data }) => setTwitterRateLimitState(data))
  messager.onMessage('getObserverId', () => getObserverId())

  // Community signal server API
  messager.onMessage('getSignal', ({ data }) => getSignal(data))
  messager.onMessage('getSignalsBatch', ({ data }) => getSignalsBatch(data))
  messager.onMessage('submitSignal', async ({ data }) => {
    await submitSignal(data.accountId, data.observerId, {
      basedIn: data.basedIn,
      granularity: data.granularity,
      connectedRegion: data.connectedRegion,
      connectedPlatform: data.connectedPlatform,
      likelyProxy: data.likelyProxy,
    })
  })
  messager.onMessage('submitSignalsBatch', async ({ data }) => {
    await submitSignalsBatch(data.observerId, data.observations)
  })

  // Rule sync
  messager.onMessage('syncRules', async ({ data }) => {
    const updated = await syncRules(data ?? false)
    if (updated) {
      broadcastExtensionChange('rules')
      await broadcastToSupportedTabs('rules')
    }
    return updated
  })

  // Report logged-in Twitter account info from x.com content script
  messager.onMessage('reportTwitterAccount', async ({ data }) => {
    await setCachedTwitterAccount(data)
  })

  // Relay data changes from options/popup to all supported site tabs
  messager.onMessage('notifyDataChanged', async ({ data }) => {
    if (data === 'ai') {
      resetAiUpstreamBackoff()
    }
    await broadcastToSupportedTabs(data)
  })

  // AI filtering RPCs
  messager.onMessage('getAiConfig', () => getAiContentConfig())
  messager.onMessage('classifyTweetsAi', async ({ data }) => {
    const normalized = Array.isArray(data) ? { items: data, platform: 'unknown' as const } : data
    const result = await classifyBatchInBackground(normalized)
    if (result.usage) {
      broadcastExtensionChange('ai')
    }
    return result
  })
  messager.onMessage('reportAiFeedback', async ({ data }) => {
    const preClickSettings = await getAiSettings()
    await addTopicNegativeExample(data.topicId, data.tweetText)
    broadcastExtensionChange('ai')
    await broadcastToSupportedTabs('ai')
    reportAiFeedbackInBackground(data, { preClickSettings }).catch(() => {})
  })
  messager.onMessage('saveAiMatchStats', async ({ data }) => {
    await incrementAiTopicMatches(data)
    broadcastExtensionChange('ai')
  })

  // Ask AI recent page samples & active tab platform detection
  messager.onMessage('saveRecentSamples', async ({ data }) => {
    await saveRecentPlatformSamples(data.platform, data.samples)
  })
  messager.onMessage('getActiveTabPlatform', async () => {
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
      return detectPlatformFromUrl(tab?.url)
    } catch {
      return null
    }
  })

  messager.onMessage('getActiveTabInfo', async () => {
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
      return {
        platform: detectPlatformFromUrl(tab?.url),
        url: tab?.url,
      }
    } catch {
      return { platform: null }
    }
  })

  messager.onMessage('getLivePageSamples', async ({ data: platform }) => {
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
      if (tab?.id !== undefined && detectPlatformFromUrl(tab.url) === platform) {
        const live = await messager.sendMessage('getLivePageSamples', platform, tab.id)
        if (Array.isArray(live) && live.length > 0) {
          saveRecentPlatformSamples(platform, live).catch(() => {})
          return live
        }
      }
    } catch {
      // Tab may not have an active content script yet — fall back to cached samples
    }
    return []
  })

  let activeRulePreview: RulePreviewInput | null = null

  messager.onMessage('getActiveRulePreview', () => activeRulePreview)

  messager.onMessage('setRulePreview', async ({ data: preview }) => {
    activeRulePreview = preview
    if (!preview) {
      // Clear preview highlights across all open supported tabs
      try {
        const tabs = await browser.tabs.query({ url: getActivePlatformUrlPatterns() })
        await Promise.all(
          tabs.map((t) =>
            t.id !== undefined ? messager.sendMessage('setRulePreview', null, t.id).catch(() => {}) : Promise.resolve(),
          ),
        )
      } catch {
        // Non-fatal
      }
      return { matchedCount: 0, total: 0 }
    }
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
      if (tab?.id !== undefined && detectPlatformFromUrl(tab.url) === preview.platform) {
        return await messager.sendMessage('setRulePreview', preview, tab.id)
      }
    } catch {
      // Non-fatal if tab doesn't have content script
    }
    return { matchedCount: 0, total: 0 }
  })

  // Re-apply active rule preview automatically when the user navigates/paginates or switches back to a tab
  browser.tabs.onUpdated?.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status !== 'complete' || !activeRulePreview) return
    if (detectPlatformFromUrl(tab.url) === activeRulePreview.platform) {
      messager.sendMessage('setRulePreview', activeRulePreview, tabId).catch(() => {})
    }
  })

  browser.tabs.onActivated?.addListener(async ({ tabId }) => {
    if (!activeRulePreview) return
    try {
      const tab = await browser.tabs.get(tabId)
      if (detectPlatformFromUrl(tab.url) === activeRulePreview.platform) {
        messager.sendMessage('setRulePreview', activeRulePreview, tabId).catch(() => {})
      }
    } catch {
      // Non-fatal
    }
  })

  // Open options page with subscribe preview for #tf-sub=<remoteId> links
  messager.onMessage('openSubscribe', async ({ data: remoteId }) => {
    const baseUrl = browser.runtime.getURL('/options.html')
    const targetUrl = `${baseUrl}?subscribe=${encodeURIComponent(remoteId)}`
    try {
      const existingTabs = await browser.tabs.query({ url: [`${baseUrl}*`] })
      const existing = existingTabs[0]
      if (existing?.id) {
        await browser.tabs.update(existing.id, { active: true })
        if (existing.windowId !== undefined) {
          await browser.windows?.update(existing.windowId, { focused: true }).catch(() => {})
        }
        try {
          await messager.sendMessage('openSubscribeInOptions', remoteId)
          return
        } catch {
          await browser.tabs.update(existing.id, { url: targetUrl })
          return
        }
      }
    } catch {
      // Fall through to opening a new tab
    }
    await browser.tabs.create({ url: targetUrl })
  })
})
