import { messager } from '@/lib/message'
import { BRIDGE_PING_EVENT, BRIDGE_READY_EVENT, eventMessager } from '@/lib/event-message'
import { registerMuteWordToastListener } from '@/lib/ui/mute-word-toast'

export default defineContentScript({
  matches: ['*://x.com/*', '*://www.youtube.com/*', '*://music.youtube.com/*', '*://bsky.app/*', '*://substack.com/*'],
  runAt: 'document_start',
  world: 'ISOLATED',

  main(ctx) {
    const stopMuteWordToast = registerMuteWordToastListener()
    ctx.onInvalidated(stopMuteWordToast)

    // Legacy x.com IDB migration (read-only snapshot from MAIN world → background)
    eventMessager.onMessage('isLegacyMigrated', () => messager.sendMessage('isLegacyMigrated', undefined))
    eventMessager.onMessage('importLegacyData', ({ data }) => messager.sendMessage('importLegacyData', data))
    eventMessager.onMessage('importLegacySignalCacheChunk', ({ data }) =>
      messager.sendMessage('importLegacySignalCacheChunk', data),
    )

    // Extension-origin DB & settings RPCs (MAIN world → background)
    eventMessager.onMessage('getInitData', ({ data }) => messager.sendMessage('getInitData', data ?? 'x'))
    eventMessager.onMessage('getMergedRules', ({ data }) => messager.sendMessage('getMergedRules', data ?? 'x'))
    eventMessager.onMessage('getFilterEnabled', ({ data }) => messager.sendMessage('getFilterEnabled', data ?? 'x'))
    eventMessager.onMessage('incrementSiteStats', ({ data }) => messager.sendMessage('incrementSiteStats', data))
    eventMessager.onMessage('addBlockLog', ({ data }) => messager.sendMessage('addBlockLog', data))

    // Community signal local cache & rate limit (MAIN world → background)
    eventMessager.onMessage('getSignalCacheEntry', ({ data }) => messager.sendMessage('getSignalCacheEntry', data))
    eventMessager.onMessage('getSignalCacheEntries', ({ data }) => messager.sendMessage('getSignalCacheEntries', data))
    eventMessager.onMessage('setConfirmedSignal', ({ data }) => messager.sendMessage('setConfirmedSignal', data))
    eventMessager.onMessage('setUnconfirmedSignal', ({ data }) => messager.sendMessage('setUnconfirmedSignal', data))
    eventMessager.onMessage('setSignalCacheBatch', ({ data }) => messager.sendMessage('setSignalCacheBatch', data))
    eventMessager.onMessage('getTwitterRateLimitState', () =>
      messager.sendMessage('getTwitterRateLimitState', undefined),
    )
    eventMessager.onMessage('setTwitterRateLimitState', ({ data }) =>
      messager.sendMessage('setTwitterRateLimitState', data),
    )
    eventMessager.onMessage('getObserverId', () => messager.sendMessage('getObserverId', undefined))

    // Community signal server API (MAIN world → background)
    eventMessager.onMessage('getSignal', ({ data }) => messager.sendMessage('getSignal', data))
    eventMessager.onMessage('getSignalsBatch', ({ data }) => messager.sendMessage('getSignalsBatch', data))
    eventMessager.onMessage('submitSignal', ({ data }) => messager.sendMessage('submitSignal', data))
    eventMessager.onMessage('submitSignalsBatch', ({ data }) => messager.sendMessage('submitSignalsBatch', data))

    // Rule sync & subscribe UI (MAIN world → background)
    eventMessager.onMessage('syncRules', ({ data }) => messager.sendMessage('syncRules', data ?? false))
    eventMessager.onMessage('openSubscribe', ({ data }) => messager.sendMessage('openSubscribe', data))
    eventMessager.onMessage('reportTwitterAccount', ({ data }) => messager.sendMessage('reportTwitterAccount', data))

    // AI filtering (MAIN world → background)
    eventMessager.onMessage('getAiConfig', () => messager.sendMessage('getAiConfig', undefined))
    eventMessager.onMessage('classifyTweetsAi', ({ data }) =>
      messager.sendMessage('classifyTweetsAi', Array.isArray(data) ? { items: data, platform: 'unknown' } : data),
    )
    eventMessager.onMessage('reportAiFeedback', ({ data }) => messager.sendMessage('reportAiFeedback', data))
    eventMessager.onMessage('saveAiMatchStats', ({ data }) => messager.sendMessage('saveAiMatchStats', data))
    eventMessager.onMessage('saveRecentSamples', ({ data }) => messager.sendMessage('saveRecentSamples', data))
    eventMessager.onMessage('getActiveRulePreview', () => messager.sendMessage('getActiveRulePreview', undefined))

    // Broadcast from background → MAIN world when rules or settings change
    messager.onMessage('dataChanged', ({ data }) => {
      eventMessager.sendMessage('dataChanged', data).catch(() => {})
    })
    messager.onMessage('getLivePageSamples', () => eventMessager.sendMessage('getLivePageSamples', undefined))
    messager.onMessage('setRulePreview', ({ data }) => eventMessager.sendMessage('setRulePreview', data))

    // Handshake: let MAIN-world filter.content.ts know all listeners are registered,
    // regardless of whether MAIN or ISOLATED executed first at document_start.
    const announceReady = () => {
      window.dispatchEvent(new CustomEvent(BRIDGE_READY_EVENT))
    }
    window.addEventListener(BRIDGE_PING_EVENT, announceReady)
    announceReady()
  },
})
