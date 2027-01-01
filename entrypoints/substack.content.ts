import { Vista, interceptFetch, interceptXHR } from '@rxliuli/vista'
import type { PublicPath } from 'wxt/browser'
import { createEventBridgeTransport, runSiteFilter } from '@/lib/sites/runtime'
import { createSubstackAdapter } from '@/lib/sites/substack'
import { isSubstackApiUrl, SubstackItemCache } from '@/lib/sites/substack-api'

export default defineContentScript({
  matches: ['*://substack.com/*'],
  runAt: 'document_start',
  world: 'MAIN',
  main() {
    const ctx = new ContentScriptContext('/content-scripts/substack.js' as PublicPath)
    const apiCache = new SubstackItemCache()

    const vista = new Vista([interceptFetch, interceptXHR])
    vista.use(async (c, next) => {
      await next()
      if (!isSubstackApiUrl(c.req.url)) return
      try {
        const cloned = c.res.clone()
        const json = await cloned.json()
        apiCache.ingestResponse(json)
      } catch {
        // Ignore non-JSON or aborted responses
      }
    })
    vista.intercept()

    const dispose = runSiteFilter(createSubstackAdapter(apiCache), createEventBridgeTransport())
    ctx.onInvalidated(() => {
      dispose()
      vista.destroy()
    })
  },
})
