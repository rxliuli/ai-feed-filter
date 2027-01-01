import { redditAdapter } from '@/lib/sites/reddit'
import { runSiteFilter } from '@/lib/sites/runtime'
import { registerMuteWordToastListener } from '@/lib/ui/mute-word-toast'

export default defineContentScript({
  matches: ['*://*.reddit.com/*'],
  runAt: 'document_idle',
  world: 'ISOLATED',

  main(ctx) {
    const dispose = runSiteFilter(redditAdapter)
    const stopMuteWordToast = registerMuteWordToastListener()
    ctx.onInvalidated(() => {
      dispose()
      stopMuteWordToast()
    })
  },
})
