import { Vista, interceptFetch } from '@rxliuli/vista'
import type { PublicPath } from 'wxt/browser'
import { createBlueskyAdapter } from '@/lib/sites/bluesky'
import { BlueskyPostCache, parseBlueskyFeedResponse } from '@/lib/sites/bluesky-api'
import { createEventBridgeTransport, runSiteFilter } from '@/lib/sites/runtime'

export default defineContentScript({
  matches: ['*://bsky.app/*'],
  runAt: 'document_start',
  world: 'MAIN',

  main() {
    const ctx = new ContentScriptContext('/content-scripts/bluesky.js' as PublicPath)
    const apiCache = new BlueskyPostCache()

    const vista = new Vista([interceptFetch])
    vista.use(async (c, next) => {
      await next()
      if (!c.req.url.includes('/xrpc/app.bsky.feed.')) return
      if (!c.res.ok) return
      try {
        const json = await c.res.clone().json()
        const posts = parseBlueskyFeedResponse(json)
        if (posts.length > 0) {
          apiCache.addMany(posts)
        }
      } catch {
        // Ignore non-JSON or aborted responses
      }
    })
    vista.intercept()

    const dispose = runSiteFilter(createBlueskyAdapter(apiCache), createEventBridgeTransport())
    ctx.onInvalidated(() => {
      dispose()
      vista.destroy()
    })
  },
})
