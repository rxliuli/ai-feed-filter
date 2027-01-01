import { hackerNewsAdapter } from '@/lib/sites/hackernews'
import { runSiteFilter } from '@/lib/sites/runtime'
import { registerMuteWordToastListener } from '@/lib/ui/mute-word-toast'

export default defineContentScript({
  matches: ['*://news.ycombinator.com/*'],
  runAt: 'document_idle',
  world: 'ISOLATED',

  main(ctx) {
    const dispose = runSiteFilter(hackerNewsAdapter)
    const stopMuteWordToast = registerMuteWordToastListener()
    ctx.onInvalidated(() => {
      dispose()
      stopMuteWordToast()
    })
  },
})
