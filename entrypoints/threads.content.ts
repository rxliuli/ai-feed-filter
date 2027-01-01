import { runSiteFilter } from '@/lib/sites/runtime'
import { threadsAdapter } from '@/lib/sites/threads'
import { registerMuteWordToastListener } from '@/lib/ui/mute-word-toast'

export default defineContentScript({
  matches: ['*://www.threads.com/*', '*://www.threads.net/*'],
  runAt: 'document_idle',
  main(ctx) {
    const dispose = runSiteFilter(threadsAdapter)
    const stopMuteWordToast = registerMuteWordToastListener()
    ctx.onInvalidated(() => {
      dispose()
      stopMuteWordToast()
    })
  },
})
