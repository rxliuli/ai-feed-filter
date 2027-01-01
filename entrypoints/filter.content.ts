import { Vista, interceptFetch, interceptXHR } from '@rxliuli/vista'
import { observe } from '@/lib/filters'
import { TWEET_ARTICLE } from '@/lib/extract/selectors'
import { TweetDataCache, extractTweetFromDOM, findQuoteCardElements } from '@/lib/extract/tweet'
import { hasReactFiber } from '@/lib/extract/relay-store'
import type { TweetData } from '@/lib/extract/types'
import {
  SSR_GRAPHQL_STREAM_EVENT,
  SSR_GRAPHQL_STREAM_SELECTOR,
  parseGraphqlStreamPayload,
  parseTimelineResponse,
} from '@/lib/extract/api-parser'
import { getTwitterAccountInfo } from '@/lib/extract/twitter-account'
import { compileRules, evaluateCondition, matchCompiledRules, type CompiledRule } from '@/lib/rules/engine'
import { getRuleFields } from '@/lib/rules/expr'
import { eventMessager, waitForBridge } from '@/lib/event-message'
import { filterValidLegacySignals, readLegacyIdbSnapshot } from '@/lib/legacy-reader'
import type { FilterRule } from '@/lib/rules/types'
import type { PublicPath } from 'wxt/browser'
import { captureAuth } from '@/lib/api/twitter-auth'
import { enqueue, cancel, isBlocked, isPending, cancelAll, UNDO_DELAY } from '@/lib/api/block-queue'
import { showBlockToast, TOAST_STYLES, type BlockToastUser } from '@/lib/api/block-toast'
import { removeContainer as removeToastContainer } from '@/lib/ui/toast'
import { flushPendingSignalSubmissions, resolveSignalsBatch } from '@/lib/signals/resolve'
import type { ResolvedSignal } from '@/lib/signals/types'
import { rulesUseSignalFields } from '@/lib/signals/detect'
import { buildTweetAiText, evaluateAiScores, shouldSendTweetToAi } from '@/lib/ai/evaluate'
import {
  ACTION_ATTR,
  AI_DOM_STYLES,
  AI_MODE_ATTR,
  PREHYDRATE_LABEL_ATTR,
  PREVIEW_ATTR,
  QUOTE_CARD_ATTR,
  TWEET_ROOT_ATTR,
  applyAiAction,
  applyCollapsedBanner,
  cleanupBannerCaptureGuard,
  clearAiAction,
} from '@/lib/ai/dom'
import { createAiBatchQueue } from '@/lib/ai/batch-queue'
import { createViewportAiGate } from '@/lib/ai/viewport-gate'
import type { AiContentConfig } from '@/lib/ai/types'
import { tweetDataToSample, type AskAiSample } from '@/lib/ask-ai/samples'
import { debug } from '@/lib/debug'

export default defineContentScript({
  matches: ['*://x.com/*'],
  runAt: 'document_start',
  world: 'MAIN',

  main() {
    // Capture hash synchronously before x.com's SPA router strips it
    const subscribeMatch = location.hash.match(/^#tf-sub=(.+)$/)

    const ctx = new ContentScriptContext('/content-scripts/filter.js' as PublicPath)
    const cache = new TweetDataCache()
    let rules: FilterRule[] = []
    let compiled: CompiledRule[] = []
    // Stats are tracked as un-persisted deltas and atomically added in background.
    // Never send absolute snapshots: a tab that hasn't finished init (or has a stale
    // snapshot) would otherwise overwrite the persisted totals.
    const pendingStats = { scanned: 0, marked: 0, hidden: 0, blocked: 0 }
    const pendingRuleDeltas: Record<string, number> = {}
    const pendingSamples = new Map<string, AskAiSample>()
    const MAX_LIVE_TWEETS = 120
    const liveTweetsById = new Map<string, { el: Element; sample: AskAiSample }>()
    let stateVersion = 0
    const processedArticleState = new WeakMap<
      Element,
      { tweetId: string; version: number; hadApiData: boolean; quoteId: string; deferredBanner: boolean }
    >()
    let filterEnabled = true
    let initialized = false
    let ssrStreamSeen = false
    let ssrHydrationSettled = false
    let forceMaterializeBanners = false
    let currentUserId: string | undefined
    let stopObserve: (() => void) | null = null
    let stopRootWaitObserver: (() => void) | null = null

    function trackLiveTweet(tweetId: string, entry: { el: Element; sample: AskAiSample }) {
      if (liveTweetsById.has(tweetId)) {
        liveTweetsById.delete(tweetId)
      } else if (liveTweetsById.size >= MAX_LIVE_TWEETS) {
        // Evict disconnected detached subtrees first so virtualized <article> nodes can be GC'd
        for (const [id, existing] of liveTweetsById) {
          if (!existing.el.isConnected) liveTweetsById.delete(id)
        }
        while (liveTweetsById.size >= MAX_LIVE_TWEETS) {
          const oldest = liveTweetsById.keys().next().value
          if (oldest === undefined) break
          liveTweetsById.delete(oldest)
        }
      }
      liveTweetsById.set(tweetId, entry)
    }

    // Community signal cache hydration. Gated on
    // signalFieldsInUse so accounts that never touch a based_in/likely_proxy/connected_region
    // rule never trigger any extra network calls or data sharing at all.
    let signalFieldsInUse = false
    const signalCache = new Map<string, ResolvedSignal | null>() // null = attempted this session, still unresolved
    const pendingSignalResolution = new Set<string>()
    const signalQueue = new Map<string, string>() // accountId -> screenName
    let signalFlushTimer: ReturnType<typeof setTimeout> | null = null
    const SIGNAL_BATCH_SIZE = 50
    const SIGNAL_FLUSH_DELAY_MS = 100

    // --- AI Topic Filtering state (TypeSafe AI via background proxy or BYOK) ---
    let aiConfig: AiContentConfig = {
      defaultDisplayMode: 'collapsed',
      hasProvider: false,
      providerKind: 'shared-server',
      topicsSignature: '[]',
      topics: [],
    }
    let aiPausedReason: 'quota' | 'auth' | null = null
    let aiBackoffUntil = 0
    const aiScoreCache = new Map<string, Record<string, number>>()
    const aiDismissedIds = new Set<string>()
    const aiExpandedIds = new Set<string>()
    const ruleExpandedIds = new Set<string>()
    const aiMatchedTopicIds = new Set<string>() // tweetId already counted for AI match stats
    const pendingAiTopicCounts: Record<string, number> = {}

    function isAiActive(): boolean {
      return filterEnabled && aiConfig.hasProvider && aiPausedReason === null && aiConfig.topics.some((t) => t.enabled)
    }

    const aiBatchQueue = createAiBatchQueue({
      isActive: () => isAiActive() && Date.now() >= aiBackoffUntil,
      shouldSkip: (tweetId) => aiScoreCache.has(tweetId) || aiDismissedIds.has(tweetId),
      onFlush: async (batch) => {
        const signatureAtRequest = aiConfig.topicsSignature
        try {
          const res = await eventMessager.sendMessage('classifyTweetsAi', { items: batch, platform: 'x' })
          if (res.authRequired) {
            aiPausedReason = 'auth'
            aiBatchQueue.clear()
            viewportAiGate.clear()
            return
          }
          if (res.quotaExhausted) {
            aiPausedReason = 'quota'
            aiBatchQueue.clear()
            viewportAiGate.clear()
          }
          if (res.retryAfterMs && res.retryAfterMs > 0) {
            aiBackoffUntil = Math.max(aiBackoffUntil, Date.now() + res.retryAfterMs)
            aiBatchQueue.clear()
          }
          // Discard results if user changed AI topics while request was in flight
          if (signatureAtRequest !== aiConfig.topicsSignature) return

          const updatedIds: string[] = []
          for (const [tweetId, scores] of Object.entries(res.results)) {
            aiScoreCache.set(tweetId, scores)
            updatedIds.push(tweetId)
          }
          if (updatedIds.length > 0) {
            applyAiResultsToVisible(updatedIds)
          }
        } catch (err) {
          debug.warn('AI batch classification failed:', err)
        }
      },
    })

    const viewportAiGate = createViewportAiGate({
      inViewportDwellMs: 80,
      onEligible: (tweetId, text, el, inViewport) => {
        aiBatchQueue.enqueue(tweetId, text, el, inViewport)
      },
    })

    function applyAiResultsToVisible(tweetIds: string[]) {
      if (!isAiActive()) return
      const idSet = new Set(tweetIds)
      const matchedArticles = new Set<Element>()
      for (const el of document.querySelectorAll(`[${TWEET_ID_ATTR}]`)) {
        const tid = el.getAttribute(TWEET_ID_ATTR)
        if (!tid || !idSet.has(tid)) continue
        const root = el.hasAttribute(TWEET_ROOT_ATTR) ? el : el.closest(`[${TWEET_ROOT_ATTR}]`)
        if (root) matchedArticles.add(root)
      }
      if (matchedArticles.size > 0) {
        for (const root of matchedArticles) {
          processedArticleState.delete(root)
        }
        processTweets(Array.from(matchedArticles))
      }
    }

    function setCompiledRules(newRules: FilterRule[]) {
      rules = newRules
      compiled = compileRules(rules)
      signalFieldsInUse = rulesUseSignalFields(rules)
      stateVersion++
    }

    async function flushSignalQueue() {
      if (signalQueue.size === 0) return
      const batch: { accountId: string; screenName: string }[] = []
      for (const [accountId, screenName] of signalQueue) {
        batch.push({ accountId, screenName })
        signalQueue.delete(accountId)
        if (batch.length >= SIGNAL_BATCH_SIZE) break
      }
      if (batch.length === 0) return

      const resolvedAccountIds = new Set<string>()
      try {
        const resolved = await resolveSignalsBatch(batch)
        for (const { accountId } of batch) {
          const signal = resolved.get(accountId) ?? null
          signalCache.set(accountId, signal)
          if (signal) resolvedAccountIds.add(accountId)
        }
      } catch {
        for (const { accountId } of batch) {
          signalCache.set(accountId, null)
        }
      } finally {
        for (const { accountId } of batch) {
          pendingSignalResolution.delete(accountId)
        }
      }
      // Targeted re-evaluation: only re-process visible articles whose author (or quote author)
      // just received a resolved signal, avoiding a full-page teardown/rescan.
      if (resolvedAccountIds.size > 0 && filterEnabled) {
        const affected: Element[] = []
        const articles = document.querySelectorAll(TWEET_ARTICLE)
        for (const el of articles) {
          if (el.parentElement?.closest('article')) continue
          const tid = el.getAttribute(TWEET_ID_ATTR)
          const cached = tid ? cache.getByTweetId(tid) : undefined
          let matchesAuthor = Boolean(cached?.userId && resolvedAccountIds.has(cached.userId))
          let q = cached?.quotedTweet
          while (!matchesAuthor && q) {
            if (q.userId && resolvedAccountIds.has(q.userId)) matchesAuthor = true
            q = q.quotedTweet
          }
          if (matchesAuthor) {
            processedArticleState.delete(el)
            viewportAiGate.untrack(el)
            clearQuoteCardsIn(el)
            clearAction(el)
            affected.push(el)
          }
        }
        if (affected.length > 0) {
          processTweets(affected)
        }
      }
      if (signalQueue.size > 0 && !signalFlushTimer) {
        signalFlushTimer = setTimeout(() => {
          signalFlushTimer = null
          flushSignalQueue().catch(() => {})
        }, SIGNAL_FLUSH_DELAY_MS)
      }
    }

    function enqueueSignalsForResolution(items: { accountId: string; screenName: string }[]) {
      for (const { accountId, screenName } of items) {
        signalQueue.set(accountId, screenName)
      }
      if (signalQueue.size >= SIGNAL_BATCH_SIZE) {
        if (signalFlushTimer) {
          clearTimeout(signalFlushTimer)
          signalFlushTimer = null
        }
        flushSignalQueue().catch(() => {})
      } else if (!signalFlushTimer) {
        signalFlushTimer = setTimeout(() => {
          signalFlushTimer = null
          flushSignalQueue().catch(() => {})
        }, SIGNAL_FLUSH_DELAY_MS)
      }
    }

    // Extract current user ID from twid cookie (or new X __INITIAL_DATA__.viewerId)
    function getCurrentUserId(): string | undefined {
      const match = document.cookie.match(/(?:^|;\s*)twid=([^;]*)/)
      if (match?.[1]) return decodeURIComponent(match[1]).split('=')[1]
      const viewerId = (window as unknown as { __INITIAL_DATA__?: { viewerId?: string } }).__INITIAL_DATA__?.viewerId
      return typeof viewerId === 'string' && viewerId ? viewerId : undefined
    }

    // --- 1. Vista: intercept Twitter API responses ---
    const vista = new Vista([interceptFetch, interceptXHR])
    vista.use(async (c, next) => {
      // Capture auth headers from any outgoing request
      const auth = c.req.headers.get('authorization')
      if (auth) captureAuth(auth)

      await next()
      // Intercept both classic (`https://x.com/i/api/graphql/`) and new Relay (`https://api.x.com/graphql/`) endpoints
      if (
        !c.req.url.startsWith('https://x.com/i/api/graphql/') &&
        !c.req.url.startsWith('https://api.x.com/graphql/')
      ) {
        return
      }
      try {
        const cloned = c.res.clone()
        const json = await cloned.json()
        const tweets = parseTimelineResponse(json)
        if (tweets.length > 0) {
          if (debug.enabled) {
            const op = c.req.url.match(/\/graphql\/[^/]+\/(\w+)/)?.[1] ?? c.req.url
            // Log the rule-field view (user.verified, tweet.text, ... — exactly what a
            // rule can reference, see getRuleFields in lib/rules/expr/evaluator.ts).
            debug.ns('api')(
              `Intercepted ${tweets.length} tweets (${op}):`,
              tweets.map((t) => getRuleFields(t)),
            )
          }
          cache.addAll(tweets)
          // Re-process visible tweets that were skipped due to missing API data.
          // AI classification is gated by viewportAiGate (IntersectionObserver + lookahead)
          // so offscreen prefetched GraphQL tweets do not burn daily quota.
          if (initialized) {
            processVisible()
          }
        }
      } catch (err) {
        debug.warn('Failed to parse GraphQL response:', err)
      }
    })
    vista.intercept()

    // --- 1b. New X Relay SSR inline GraphQL stream (`x-web:graphql-request-stream`) ---
    function ingestSsrGraphqlStream(payload: unknown, source: string) {
      ssrStreamSeen = true
      const tweets = parseGraphqlStreamPayload(payload)
      if (tweets.length === 0) return
      if (debug.enabled) {
        debug.ns('api')(
          `Ingested ${tweets.length} SSR stream tweets (${source}):`,
          tweets.map((t) => getRuleFields(t)),
        )
      }
      cache.addAll(tweets)
      if (initialized) {
        processVisible()
      }
    }

    const handleSsrGraphqlStreamEvent = (event: Event) => {
      ingestSsrGraphqlStream((event as CustomEvent).detail, SSR_GRAPHQL_STREAM_EVENT)
    }
    document.addEventListener(SSR_GRAPHQL_STREAM_EVENT, handleSsrGraphqlStreamEvent)

    // Fallback scan for any inline stream <script> tags already parsed before content script ran
    for (const scriptEl of document.querySelectorAll(SSR_GRAPHQL_STREAM_SELECTOR)) {
      ingestSsrGraphqlStream(scriptEl.textContent, SSR_GRAPHQL_STREAM_SELECTOR)
    }

    // --- 2. Legacy read-only migration + load rules, settings, stats ---
    function reportAccountInfo() {
      const info = getTwitterAccountInfo()
      const profileLink = document.querySelector<HTMLAnchorElement>('[data-testid="AppTabBar_Profile_Link"]')
      const initialScreenName = (window as unknown as { __INITIAL_DATA__?: { viewerScreenName?: string } })
        .__INITIAL_DATA__?.viewerScreenName
      const screenName = profileLink?.getAttribute('href')?.replace(/^\//, '') || initialScreenName || undefined
      if (info || screenName) {
        eventMessager
          .sendMessage('reportTwitterAccount', {
            screenName,
            createdAt: info?.createdAt,
            followersCount: info?.followersCount,
          })
          .catch(() => {})
      }
    }

    const init = async () => {
      await waitForBridge()

      // Single-roundtrip fast path: `getInitData` returns `legacyMigrated` alongside rules & settings
      // (and hits bridge.content.ts's document_start prefetch). Only run legacy x.com IDB migration
      // on the very first load when `legacyMigrated === false`.
      let initData = await eventMessager.sendMessage('getInitData', undefined)
      let pendingSignalCacheChunks: ReturnType<typeof filterValidLegacySignals> = []

      if (initData.legacyMigrated === false) {
        try {
          const snapshot = await readLegacyIdbSnapshot()
          if (snapshot) {
            pendingSignalCacheChunks = filterValidLegacySignals(snapshot.signalCache)
            await eventMessager.sendMessage('importLegacyData', {
              rules: snapshot.rules,
              kv: snapshot.kv,
              blockLogs: snapshot.blockLogs,
              signalCache: [],
            })
            initData = await eventMessager.sendMessage('getInitData', undefined)
          } else {
            // Fresh install with no legacy x.com IDB: persist migrated flag asynchronously without blocking startup
            eventMessager.sendMessage('importLegacyData', null).catch(() => {})
          }
        } catch (err) {
          debug.warn('Legacy IDB migration check failed:', err)
        }
      }

      setCompiledRules(initData.rules)
      filterEnabled = initData.enabled
      aiConfig = initData.aiConfig
      aiPausedReason = null
      aiBackoffUntil = 0
      currentUserId = getCurrentUserId()
      initialized = true

      // Stream non-expired legacy signal-cache entries in chunks of 2000 without blocking startup
      if (pendingSignalCacheChunks.length > 0) {
        const CHUNK_SIZE = 2000
        ;(async () => {
          for (let i = 0; i < pendingSignalCacheChunks.length; i += CHUNK_SIZE) {
            await eventMessager.sendMessage(
              'importLegacySignalCacheChunk',
              pendingSignalCacheChunks.slice(i, i + CHUNK_SIZE),
            )
          }
        })().catch((err) => debug.warn('Legacy signal-cache chunk import failed:', err))
      }

      // Report account info once DOM settles so Options page has screenName & publish eligibility
      reportAccountInfo()
      setTimeout(reportAccountInfo, 3000)
    }

    // --- 3. Debounced stats persistence ---
    let saveTimer: ReturnType<typeof setTimeout> | null = null
    function flushStats() {
      const delta = { ...pendingStats }
      pendingStats.scanned = pendingStats.marked = pendingStats.hidden = pendingStats.blocked = 0
      const ruleDeltas: Record<string, number> = {}
      for (const [id, n] of Object.entries(pendingRuleDeltas)) {
        if (n > 0) ruleDeltas[id] = n
        delete pendingRuleDeltas[id]
      }
      const hasDelta = delta.scanned > 0 || delta.marked > 0 || delta.hidden > 0 || delta.blocked > 0
      if (!hasDelta && Object.keys(ruleDeltas).length === 0) return Promise.resolve()
      return eventMessager.sendMessage('incrementSiteStats', { platform: 'x', delta, ruleDeltas }).catch(() => {})
    }
    function scheduleSave() {
      if (saveTimer) return
      saveTimer = setTimeout(async () => {
        saveTimer = null
        await flushStats()
        const aiCounts = { ...pendingAiTopicCounts }
        if (Object.keys(aiCounts).length > 0) {
          for (const k of Object.keys(pendingAiTopicCounts)) delete pendingAiTopicCounts[k]
          await eventMessager.sendMessage('saveAiMatchStats', aiCounts).catch(() => {})
        }
        if (pendingSamples.size > 0) {
          const samples = Array.from(pendingSamples.values()).slice(0, 15)
          pendingSamples.clear()
          await eventMessager.sendMessage('saveRecentSamples', { platform: 'x', samples }).catch(() => {})
        }
      }, 2000)
    }

    // --- 4. Apply filter action to a tweet element ---
    const MARK_ATTR = 'data-tf-filtered'
    const LABEL_ATTR = 'data-tf-label'
    const TWEET_ID_ATTR = 'data-tf-tweet-id'
    const USERNAME_ATTR = 'data-tf-username'

    // Inject stylesheet so styles survive Twitter's inline style resets
    const style = document.createElement('style')
    style.textContent = TOAST_STYLES + AI_DOM_STYLES
    ;(document.head ?? document.documentElement).appendChild(style)

    // Track unique tweet IDs to avoid inflated stats from virtual list recycling
    const scannedIds = new Set<string>()
    const filteredIds = new Set<string>()

    // Session-level whitelist: users who were Undo'd won't be re-blocked until page refresh
    const blockWhitelist = new Set<string>()

    function areAllLiveArticlesHydrated(): boolean {
      const articles = document.querySelectorAll(TWEET_ARTICLE)
      if (articles.length === 0) return false
      for (const art of articles) {
        if (art.parentElement?.closest('article')) continue
        if (art.getAttribute('data-testid') === 'tweet') continue
        if (!hasReactFiber(art)) return false
      }
      return true
    }

    function shouldDeferBannerDom(enclosingArticle?: Element): boolean {
      if (!ssrStreamSeen || ssrHydrationSettled || forceMaterializeBanners || !enclosingArticle) return false
      if (enclosingArticle.getAttribute('data-testid') === 'tweet') return false
      if (!hasReactFiber(enclosingArticle)) return true
      if (areAllLiveArticlesHydrated()) {
        ssrHydrationSettled = true
        return false
      }
      return true
    }

    function applyAction(
      el: Element,
      rule: FilterRule,
      user?: BlockToastUser,
      tweetId?: string,
      enclosingArticle?: Element,
      deferBannerDom = false,
    ) {
      const article = el as HTMLElement
      const existingMark = article.getAttribute(MARK_ATTR)
      if (existingMark) {
        const canUpgradePrehydratedBanner =
          existingMark === rule.id &&
          rule.action === 'mark' &&
          !deferBannerDom &&
          article.hasAttribute(PREHYDRATE_LABEL_ATTR)
        if (!canUpgradePrehydratedBanner) return // DOM-level dedup
      }

      const resolved = rule.action

      if (resolved === 'block') {
        if (!user || blockWhitelist.has(user.userId)) return

        // Skip blocking if enclosing article is already occluded or element is hidden
        if (enclosingArticle && enclosingArticle !== el && isElementOccluded(enclosingArticle)) return
        if (!article.checkVisibility()) return

        if (user.isBlocking) {
          article.setAttribute(MARK_ATTR, rule.id)
          article.setAttribute(ACTION_ATTR, 'hide')
          return
        }

        if (!isBlocked(user.userId) && !isPending(user.userId)) {
          article.setAttribute(MARK_ATTR, rule.id)
          article.setAttribute(ACTION_ATTR, 'block-pending')
          article.setAttribute(USERNAME_ATTR, user.username)

          const dismiss = showBlockToast(user, rule.name, UNDO_DELAY, () => {
            cancel(user.userId)
            blockWhitelist.add(user.userId)
          })

          const userPendingSelector = `[${ACTION_ATTR}="block-pending"][${USERNAME_ATTR}="${user.username}"]`
          enqueue(
            {
              userId: user.userId,
              username: user.username,
              displayName: user.displayName ?? user.username,
              ruleName: rule.name,
              ruleId: rule.id,
              tweetId: tweetId ?? '',
            },
            () => {
              document.querySelectorAll(userPendingSelector).forEach((el) => {
                el.setAttribute(ACTION_ATTR, 'hide')
              })
              pendingStats.blocked++
              scheduleSave()
              dismiss()
            },
            () => {
              document.querySelectorAll(userPendingSelector).forEach((el) => {
                clearAction(el)
              })
              dismiss()
            },
          )
        } else if (isBlocked(user.userId)) {
          article.setAttribute(MARK_ATTR, rule.id)
          article.setAttribute(ACTION_ATTR, 'hide')
        } else if (isPending(user.userId)) {
          article.setAttribute(MARK_ATTR, rule.id)
          article.setAttribute(ACTION_ATTR, 'block-pending')
          article.setAttribute(USERNAME_ATTR, user.username)
        }
        return
      }

      article.setAttribute(MARK_ATTR, rule.id)
      article.setAttribute(ACTION_ATTR, resolved)

      if (resolved === 'mark') {
        applyCollapsedBanner(el, {
          key: `rule:${rule.id}`,
          badgeText: rule.name,
          username: user?.username ?? '',
          initialExpanded: tweetId ? ruleExpandedIds.has(tweetId) : false,
          deferBannerDom,
          onToggleExpand: tweetId
            ? (expanded) => {
                if (expanded) ruleExpandedIds.add(tweetId)
                else ruleExpandedIds.delete(tweetId)
                if (enclosingArticle?.isConnected) {
                  processedArticleState.delete(enclosingArticle)
                  processTweets([enclosingArticle])
                }
              }
            : undefined,
        })
      }
    }

    function clearAction(el: Element) {
      clearAiAction(el)
      const article = el as HTMLElement
      if (!article.getAttribute(MARK_ATTR)) return
      article.removeAttribute(MARK_ATTR)
      article.removeAttribute(ACTION_ATTR)
      article.removeAttribute(TWEET_ID_ATTR)
      article.removeAttribute(USERNAME_ATTR)
      const label = article.querySelector(`:scope > [${LABEL_ATTR}]`)
      if (label) label.remove()
    }

    function clearQuoteCard(card: Element) {
      viewportAiGate.untrack(card)
      clearAction(card)
      clearPreviewOnElement(card)
      card.removeAttribute(TWEET_ID_ATTR)
      card.removeAttribute(QUOTE_CARD_ATTR)
    }

    function clearQuoteCardsIn(root: Element) {
      for (const card of root.querySelectorAll(`[${QUOTE_CARD_ATTR}]`)) {
        clearQuoteCard(card)
      }
    }

    function isElementOccluded(el: Element): boolean {
      const action = el.getAttribute(ACTION_ATTR)
      if (action === 'hide' || action === 'block-pending') return true
      const aiMode = el.getAttribute(AI_MODE_ATTR)
      return aiMode === 'collapsed' || aiMode === 'hidden'
    }

    // --- 5. Process matched tweet articles (layered: L0 -> L1 -> L2) ---
    let hydrationRetryTimer: ReturnType<typeof setTimeout> | null = null
    let hydrationRetryAttempts = 0
    const MAX_HYDRATION_RETRIES = 10

    let bannerUpgradeTimer: ReturnType<typeof setTimeout> | null = null
    let bannerUpgradeAttempts = 0
    const MAX_BANNER_UPGRADE_RETRIES = 25

    function scheduleHydrationRetry() {
      if (hydrationRetryTimer || hydrationRetryAttempts >= MAX_HYDRATION_RETRIES) return
      const delay = hydrationRetryAttempts === 0 ? 50 : 200
      hydrationRetryAttempts++
      hydrationRetryTimer = setTimeout(() => {
        hydrationRetryTimer = null
        processVisible()
      }, delay)
    }

    function scheduleBannerUpgradeRetry() {
      if (bannerUpgradeTimer) return
      bannerUpgradeAttempts++
      if (bannerUpgradeAttempts > MAX_BANNER_UPGRADE_RETRIES) {
        forceMaterializeBanners = true
      }
      bannerUpgradeTimer = setTimeout(() => {
        bannerUpgradeTimer = null
        processVisible()
      }, 150)
    }

    function processVisible() {
      const articles = document.querySelectorAll(TWEET_ARTICLE)
      if (articles.length > 0) processTweets(Array.from(articles))
    }

    function processTweetLayer(
      el: Element,
      tweetData: TweetData,
      enclosingArticle: Element,
      quoteLevel: number,
      toResolve: { accountId: string; screenName: string }[],
    ): { changed: boolean; occluded: boolean } {
      let changed = false

      // Handle virtual list recycling: element reused for a different tweet
      const prevTweetId = (el as HTMLElement).getAttribute(TWEET_ID_ATTR)
      if (prevTweetId && prevTweetId !== tweetData.tweetId) {
        viewportAiGate.untrack(el)
        aiBatchQueue.unobserveElement(el)
        if (quoteLevel === 0) {
          clearQuoteCardsIn(el)
        }
        clearAction(el)
        clearPreviewOnElement(el)
      }
      ;(el as HTMLElement).setAttribute(TWEET_ID_ATTR, tweetData.tweetId)

      // Always skip the current user's own tweets on this layer (child quote layers are still evaluated)
      if (currentUserId && tweetData.userId === currentUserId) {
        viewportAiGate.untrack(el)
        if (debug.enabled) {
          debug.ns('skip')(`@${tweetData.username} tweet=${tweetData.tweetId} L${quoteLevel} reason=own`)
        }
        return { changed, occluded: false }
      }

      // Always skip tweets from followed users on this layer (child quote layers are still evaluated)
      if (tweetData.isFollowing) {
        viewportAiGate.untrack(el)
        if (debug.enabled) {
          debug.ns('skip')(
            `@${tweetData.username} tweet=${tweetData.tweetId} L${quoteLevel} reason=followed (whitelist)`,
          )
        }
        return { changed, occluded: false }
      }

      // Hydrate community signal fields (user.based_in etc.) from the in-memory cache,
      // or queue background resolution on a miss. Skipped entirely unless some enabled
      // rule actually references these fields — see rulesUseSignalFields.
      if (signalFieldsInUse && tweetData.userId) {
        const id = tweetData.userId
        if (signalCache.has(id)) {
          const signal = signalCache.get(id)
          if (signal) Object.assign(tweetData, signal)
          // else: attempted this session, still unresolved — leave fields unset so the
          // rule engine's throwing getters treat them as unresolved (see evaluator.ts).
        } else if (!pendingSignalResolution.has(id)) {
          pendingSignalResolution.add(id)
          toResolve.push({ accountId: id, screenName: tweetData.username })
        }
      }

      // Always keep live DOM reference & preview highlight fresh (survives X SPA navigation & virtual list reuse)
      const { element: _el, quotedTweet: _qt, ...serializable } = tweetData
      const sample = tweetDataToSample(serializable)
      trackLiveTweet(tweetData.tweetId, { el, sample })
      if (currentPreview) {
        applyPreviewToTweet(tweetData.tweetId, { el, sample })
      }

      // Stats: count only unique tweet IDs
      if (!scannedIds.has(tweetData.tweetId)) {
        scannedIds.add(tweetData.tweetId)
        pendingStats.scanned++
        if (pendingSamples.size < 50) {
          pendingSamples.set(tweetData.tweetId, sample)
        }
        changed = true
      }

      const deferBannerDom = shouldDeferBannerDom(enclosingArticle)
      const matchedRule = matchCompiledRules(compiled, tweetData)
      if (debug.enabled) {
        debug.ns('match')(
          `@${tweetData.username} tweet=${tweetData.tweetId} L${quoteLevel} user.blue_verified=${tweetData.isBlueVerified} user.verified=${tweetData.isVerified} user.verified_type=${tweetData.verifiedType ?? 'null'} → ${matchedRule ? `matched "${matchedRule.name}" (${matchedRule.action})` : 'no match'}`,
        )
      }
      if (matchedRule) {
        applyAction(
          el,
          matchedRule,
          tweetData.userId
            ? {
                userId: tweetData.userId,
                username: tweetData.username,
                displayName: tweetData.displayName,
                avatarUrl: tweetData.avatarUrl,
                isBlocking: tweetData.isBlocking,
              }
            : undefined,
          tweetData.tweetId,
          enclosingArticle,
          deferBannerDom,
        )
        if (!filteredIds.has(tweetData.tweetId)) {
          filteredIds.add(tweetData.tweetId)
          if (matchedRule.action === 'hide') pendingStats.hidden++
          else if (matchedRule.action === 'block') pendingStats.hidden++ // block hides immediately; blocked incremented on execute
          else pendingStats.marked++
          matchedRule.stats.matched++
          pendingRuleDeltas[matchedRule.id] = (pendingRuleDeltas[matchedRule.id] ?? 0) + 1
          changed = true
          if (debug.enabled) {
            debug.log(
              `Matched rule "${matchedRule.name}" (${matchedRule.action}) L${quoteLevel} — @${tweetData.username} https://x.com/${tweetData.username}/status/${tweetData.tweetId}`,
            )
          }
        }
      } else if (
        isAiActive() &&
        !aiDismissedIds.has(tweetData.tweetId) &&
        shouldSendTweetToAi(tweetData, currentUserId)
      ) {
        const scores = aiScoreCache.get(tweetData.tweetId)
        if (scores) {
          const decision = evaluateAiScores(scores, aiConfig.topics, aiConfig.defaultDisplayMode)
          if (decision) {
            applyAiAction(el, decision, {
              username: tweetData.username,
              tweetText: tweetData.text,
              initialExpanded: aiExpandedIds.has(tweetData.tweetId),
              deferBannerDom,
              onToggleExpand: (expanded) => {
                if (expanded) aiExpandedIds.add(tweetData.tweetId)
                else aiExpandedIds.delete(tweetData.tweetId)
                if (enclosingArticle.isConnected) {
                  processedArticleState.delete(enclosingArticle)
                  processTweets([enclosingArticle])
                }
              },
              onNotTopic: () => {
                const wasExpanded = aiExpandedIds.has(tweetData.tweetId)
                aiExpandedIds.delete(tweetData.tweetId)
                aiDismissedIds.add(tweetData.tweetId)
                const topicThreshold = aiConfig.topics.find((t) => t.id === decision.topicId)?.threshold ?? 0.75
                eventMessager
                  .sendMessage('reportAiFeedback', {
                    topicId: decision.topicId,
                    tweetText: tweetData.text,
                    aiText: buildTweetAiText(tweetData),
                    platform: 'x',
                    score: decision.score,
                    threshold: topicThreshold,
                    wasExpanded,
                  })
                  .catch(() => {})
                if (enclosingArticle.isConnected) {
                  processedArticleState.delete(enclosingArticle)
                  processTweets([enclosingArticle])
                }
              },
            })
            if (!filteredIds.has(tweetData.tweetId)) {
              filteredIds.add(tweetData.tweetId)
              if (decision.displayMode === 'hidden') pendingStats.hidden++
              else pendingStats.marked++
              changed = true
            }
            if (!aiMatchedTopicIds.has(tweetData.tweetId)) {
              aiMatchedTopicIds.add(tweetData.tweetId)
              pendingAiTopicCounts[decision.topicId] = (pendingAiTopicCounts[decision.topicId] ?? 0) + 1
              changed = true
            }
          }
        } else if (!aiBatchQueue.has(tweetData.tweetId) && !aiBatchQueue.isPending(tweetData.tweetId)) {
          viewportAiGate.track(el, tweetData.tweetId, buildTweetAiText(tweetData))
        }
      }

      return { changed, occluded: isElementOccluded(el) }
    }

    function processTweets(elements: Element[]) {
      if (!filterEnabled) return
      let changed = false
      let anyUnresolved = false
      let anyNewlyResolved = false
      let anyPendingBannerUpgrade = false
      // Accounts newly seen this batch whose signal isn't cached yet — resolved in the
      // background after the (synchronous, DOM-perf-sensitive) loop below finishes.
      const toResolve: { accountId: string; screenName: string }[] = []

      for (const el of elements) {
        if (el.parentElement?.closest('article')) continue
        const tweetData = extractTweetFromDOM(el, cache)
        if (!tweetData || !tweetData.tweetId) {
          anyUnresolved = true
          continue
        }

        const hadApiData = Boolean(tweetData.userId)
        const quoteId = tweetData.quotedTweet?.tweetId ?? ''
        const prev = processedArticleState.get(el)
        const canUpgradeBanner = Boolean(prev?.deferredBanner && !shouldDeferBannerDom(el))
        if (
          prev &&
          !canUpgradeBanner &&
          prev.tweetId === tweetData.tweetId &&
          prev.version === stateVersion &&
          prev.hadApiData === hadApiData &&
          prev.quoteId === quoteId
        ) {
          if (prev.deferredBanner) anyPendingBannerUpgrade = true
          continue
        }

        if (!el.hasAttribute(TWEET_ROOT_ATTR)) {
          anyNewlyResolved = true
        }
        el.setAttribute(TWEET_ROOT_ATTR, '')
        const l0 = processTweetLayer(el, tweetData, el, 0, toResolve)
        if (l0.changed) changed = true

        // Walk embedded quote layers (L1 -> L2). Outer layers can collapse/hide inner layers,
        // never the reverse; occluded inner layers skip AI classification until revealed.
        const quoteCards = findQuoteCardElements(el)
        let currentQuote = tweetData.quotedTweet
        let parentOccluded = l0.occluded

        for (let i = 0; i < quoteCards.length; i++) {
          const quoteEl = quoteCards[i]!
          const quoteLevel = i + 1

          if (!currentQuote || !currentQuote.tweetId) {
            clearQuoteCard(quoteEl)
            continue
          }

          quoteEl.setAttribute(QUOTE_CARD_ATTR, String(quoteLevel))

          if (parentOccluded) {
            viewportAiGate.untrack(quoteEl)
            const prevQid = quoteEl.getAttribute(TWEET_ID_ATTR)
            if (prevQid && prevQid !== currentQuote.tweetId) {
              clearAction(quoteEl)
              clearPreviewOnElement(quoteEl)
            }
            quoteEl.setAttribute(TWEET_ID_ATTR, currentQuote.tweetId)
            currentQuote = currentQuote.quotedTweet
            continue
          }

          const quoteData: TweetData = {
            element: quoteEl,
            ...currentQuote,
          }
          const layer = processTweetLayer(quoteEl, quoteData, el, quoteLevel, toResolve)
          if (layer.changed) changed = true
          parentOccluded = layer.occluded
          currentQuote = currentQuote.quotedTweet
        }

        const deferredBanner =
          el.hasAttribute(PREHYDRATE_LABEL_ATTR) || Boolean(el.querySelector(`[${PREHYDRATE_LABEL_ATTR}]`))
        if (deferredBanner) {
          anyPendingBannerUpgrade = true
        }

        processedArticleState.set(el, {
          tweetId: tweetData.tweetId,
          version: stateVersion,
          hadApiData,
          quoteId,
          deferredBanner,
        })
      }
      if (anyNewlyResolved) {
        hydrationRetryAttempts = 0
      }
      if (anyUnresolved) {
        scheduleHydrationRetry()
      }
      if (anyPendingBannerUpgrade && !forceMaterializeBanners) {
        scheduleBannerUpgradeRetry()
      } else if (!anyPendingBannerUpgrade) {
        bannerUpgradeAttempts = 0
      }
      if (changed) {
        scheduleSave()
      }
      if (toResolve.length > 0) {
        enqueueSignalsForResolution(toResolve)
      }
    }

    // --- 6. Start observing ---
    function startObserve() {
      if (stopObserve) stopObserve()
      if (stopRootWaitObserver) {
        stopRootWaitObserver()
        stopRootWaitObserver = null
      }

      const root = document.documentElement
      if (!root) {
        const mo = new MutationObserver(() => {
          if (document.documentElement) {
            mo.disconnect()
            stopRootWaitObserver = null
            startObserve()
          }
        })
        mo.observe(document, { childList: true })
        stopRootWaitObserver = () => mo.disconnect()
        return
      }

      stopObserve = observe(root, TWEET_ARTICLE, {
        onMatch: processTweets,
        shadowDom: false,
        flushSync: true,
      })
    }

    // --- 7. Rescan all visible tweets (after rule or setting changes) ---
    function rescan() {
      stateVersion++
      if (!filterEnabled) {
        aiBatchQueue.clear()
        viewportAiGate.clear()
      }
      const articles = document.querySelectorAll(TWEET_ARTICLE)
      for (const el of articles) {
        viewportAiGate.untrack(el)
        clearQuoteCardsIn(el)
        clearAction(el)
      }
      if (filterEnabled) {
        processTweets(Array.from(articles))
      }
    }

    // --- 8. Listen for data changes from background / options / popup ---
    const stopListening = eventMessager.onMessage('dataChanged', async ({ data: type }) => {
      if (type === 'stats') return
      if (type === 'settings') {
        filterEnabled = await eventMessager.sendMessage('getFilterEnabled', undefined)
      }
      if (type === 'rules') {
        ruleExpandedIds.clear()
        setCompiledRules(await eventMessager.sendMessage('getMergedRules', undefined))
      }
      if (type === 'ai') {
        const prevSig = aiConfig.topicsSignature
        aiConfig = await eventMessager.sendMessage('getAiConfig', undefined)
        aiPausedReason = null
        aiBackoffUntil = 0
        if (prevSig !== aiConfig.topicsSignature) {
          aiScoreCache.clear()
          aiBatchQueue.clear()
          viewportAiGate.clear()
        }
      }
      rescan()
    })

    let currentPreview: { platform: string; condition?: string; matchedIds?: string[] } | null = null
    let currentPreviewIdSet: Set<string> | null = null

    function clearPreviewOnElement(el: Element) {
      if (!el.hasAttribute(PREVIEW_ATTR)) return
      el.removeAttribute(PREVIEW_ATTR)
    }

    function clearPreviewHighlights() {
      for (const el of document.querySelectorAll(`[${PREVIEW_ATTR}]`)) {
        clearPreviewOnElement(el)
      }
    }

    function applyPreviewToTweet(id: string, entry: { el: Element; sample: AskAiSample }): boolean {
      if (!currentPreview || currentPreview.platform !== 'x') return false
      const matched = currentPreviewIdSet
        ? currentPreviewIdSet.has(id)
        : Boolean(
            currentPreview.condition?.trim() &&
            entry.sample.tweetData &&
            evaluateCondition(currentPreview.condition, entry.sample.tweetData as any),
          )
      if (matched) {
        entry.el.setAttribute(PREVIEW_ATTR, '1')
      } else {
        clearPreviewOnElement(entry.el)
      }
      return matched
    }

    function applyTweetPreview(preview: { platform: string; condition?: string; matchedIds?: string[] } | null) {
      stateVersion++
      clearPreviewHighlights()
      currentPreview = preview && preview.platform === 'x' ? preview : null
      currentPreviewIdSet = currentPreview?.matchedIds ? new Set(currentPreview.matchedIds) : null
      if (!currentPreview) {
        return { matchedCount: 0, total: liveTweetsById.size }
      }
      let matchedCount = 0
      let total = 0
      for (const [id, entry] of liveTweetsById) {
        if (!entry.el.isConnected) {
          liveTweetsById.delete(id)
          continue
        }
        total++
        if (applyPreviewToTweet(id, entry)) matchedCount++
      }
      return { matchedCount, total }
    }

    eventMessager.onMessage('getLivePageSamples', () => {
      const live: AskAiSample[] = []
      for (const [id, entry] of liveTweetsById) {
        if (!entry.el.isConnected) {
          liveTweetsById.delete(id)
          continue
        }
        live.push(entry.sample)
        if (live.length >= 120) break
      }
      return live
    })

    eventMessager.onMessage('setRulePreview', ({ data: preview }) => applyTweetPreview(preview))

    // --- 9. Boot ---
    init().then(() => {
      startObserve()
      eventMessager
        .sendMessage('getActiveRulePreview', undefined)
        .then((preview) => {
          if (preview && preview.platform === 'x') applyTweetPreview(preview)
        })
        .catch(() => {})
      // Fire-and-forget sync of subscribed/published rules
      eventMessager
        .sendMessage('syncRules', undefined)
        .then(async (updated) => {
          if (updated) {
            setCompiledRules(await eventMessager.sendMessage('getMergedRules', undefined))
            rescan()
          }
        })
        .catch(() => {})

      // Trigger subscribe UI in options page if hash was captured at startup
      if (subscribeMatch?.[1]) {
        eventMessager.sendMessage('openSubscribe', subscribeMatch[1]).catch(() => {})
      }
    })

    // --- 10. Cleanup on context invalidation ---
    ctx.onInvalidated(() => {
      filterEnabled = false
      initialized = false
      document.removeEventListener(SSR_GRAPHQL_STREAM_EVENT, handleSsrGraphqlStreamEvent)
      vista.destroy()
      if (stopRootWaitObserver) {
        stopRootWaitObserver()
        stopRootWaitObserver = null
      }
      if (stopObserve) stopObserve()
      stopListening()
      cancelAll()
      if (signalFlushTimer) clearTimeout(signalFlushTimer)
      if (hydrationRetryTimer) clearTimeout(hydrationRetryTimer)
      if (bannerUpgradeTimer) clearTimeout(bannerUpgradeTimer)
      aiBatchQueue.destroy()
      signalQueue.clear()
      viewportAiGate.destroy()
      cleanupBannerCaptureGuard()
      style.remove()
      removeToastContainer()
      if (saveTimer) clearTimeout(saveTimer)
      // Final persist of any un-flushed deltas & signal observations
      flushPendingSignalSubmissions().catch(() => {})
      flushStats()
    })
  },
})
