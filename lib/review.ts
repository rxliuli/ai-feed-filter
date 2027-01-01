import { createReviewPrompt } from '@extport/sdk/review'
import type { DailyStat } from '@/lib/db'

export const FEEDBACK_URL = 'https://store.rxliuli.com/support'

export const reviewPrompt = createReviewPrompt({
  urls: {
    chrome: 'https://chromewebstore.google.com/detail/feed-filter-for-twitter/ejhilomfbamkbfehkjbhemkpaghpcglj/reviews',
    edge: 'https://microsoftedge.microsoft.com/addons/detail/bidmffpjhlmfnfmnbfhhakpnbikcbehj',
    firefox: 'https://addons.mozilla.org/firefox/addon/twitter-filter/reviews/',
    safari: 'https://apps.apple.com/app/id6759207345?action=write-review',
  },
  minActiveDays: 5,
})

/** Returns true only when at least one item was actually collapsed, hidden, or blocked. */
export function hasFilteredAction(delta: Partial<DailyStat>): boolean {
  return (delta.marked ?? 0) > 0 || (delta.hidden ?? 0) > 0 || (delta.blocked ?? 0) > 0
}
