import { Vista, interceptFetch, interceptXHR } from '@rxliuli/vista'
import type { PublicPath } from 'wxt/browser'
import { createYouTubeAdapter } from '@/lib/sites/youtube'
import { parseYouTubeCommentsResponse, YouTubeCommentCache } from '@/lib/sites/youtube-api'
import { createEventBridgeTransport, runSiteFilter } from '@/lib/sites/runtime'

export default defineContentScript({
  matches: ['*://www.youtube.com/*', '*://music.youtube.com/*'],
  runAt: 'document_start',
  world: 'MAIN',

  main() {
    const ctx = new ContentScriptContext('/content-scripts/youtube.js' as PublicPath)
    const apiCache = new YouTubeCommentCache()

    const vista = new Vista([interceptFetch, interceptXHR])
    vista.use(async (c, next) => {
      await next()
      if (!c.req.url.includes('/youtubei/v1/next')) return
      if (!c.res.ok) return
      try {
        const json = await c.res.clone().json()
        const comments = parseYouTubeCommentsResponse(json)
        if (comments.length > 0) {
          apiCache.addMany(comments)
        }
      } catch {
        // Ignore non-JSON or aborted responses
      }
    })
    vista.intercept()

    const dispose = runSiteFilter(createYouTubeAdapter(apiCache), createEventBridgeTransport())
    ctx.onInvalidated(() => {
      dispose()
      vista.destroy()
    })
  },
})
