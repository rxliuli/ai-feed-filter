/** Twitter DOM selector constants */

/** A single tweet article (supports both classic `data-testid="tweet"` and new Relay `<article>`) */
export const TWEET_ARTICLE = 'article'

/** Tweet text content */
export const TWEET_TEXT = '[data-testid="tweetText"]'

/** User avatar image */
export const USER_AVATAR = '[data-testid="Tweet-User-Avatar"] img'

/** User name link (contains /@username in href) */
export const USER_NAME_LINK = 'a[role="link"][href*="/"]'

/** Verified badge SVG */
export const VERIFIED_BADGE = '[data-testid="icon-verified"]'

/** Reply indicator */
export const REPLY_INDICATOR = '[data-testid="Tweet-Reply-Label"]'

/** Media (images, video) */
export const TWEET_MEDIA = '[data-testid="tweetPhoto"], [data-testid="videoPlayer"]'

/** Links inside tweet text */
export const TWEET_LINKS = '[data-testid="tweetText"] a[href]'

/** Timestamp link (contains the tweet ID in href like /status/123) */
export const TWEET_TIME_LINK = 'a[href*="/status/"] time'

/** User name block inside a tweet or embedded quote card */
export const USER_NAME = '[data-testid="User-Name"]'

/** Clickable container used by X for L1 quote cards */
export const QUOTE_CARD_CANDIDATE = 'div[role="link"][tabindex="0"]'

/** Nested (L2) quote tweet preview container */
export const NESTED_QUOTE_CARD = '[data-testid="nestedQuotePreview"]'
