import { runSiteFilter } from '@/lib/sites/runtime'
import { linkedinAdapter } from '@/lib/sites/linkedin'
import { registerMuteWordToastListener } from '@/lib/ui/mute-word-toast'

export default defineContentScript({
  matches: ['*://www.linkedin.com/*'],
  runAt: 'document_idle',
  main(ctx) {
    const dispose = runSiteFilter(linkedinAdapter)
    const stopMuteWordToast = registerMuteWordToastListener()
    ctx.onInvalidated(() => {
      dispose()
      stopMuteWordToast()
    })
  },
})
