import type { TweetData } from '@/lib/extract/types'
import type { AiContentConfig, AiDisplayMode, AiMatchDecision } from './types'

const URL_RE = /https?:\/\/\S+/gi
const MIN_EFFECTIVE_TEXT_LENGTH = 8
const MAX_QUOTED_TWEET_CONTEXT_CHARS = 240

/** Check whether raw post/comment text has enough non-URL content to warrant AI classification. */
export function shouldSendTextToAi(text: string): boolean {
  const stripped = text.replace(URL_RE, '').trim()
  return stripped.length >= MIN_EFFECTIVE_TEXT_LENGTH
}

/**
 * Build the classification input text for an X tweet, attaching a concise quoted-tweet summary
 * when present so short reactions to quoted posts are evaluated with their actual context.
 */
export function buildTweetAiText(tweet: Pick<TweetData, 'text' | 'quotedTweet'>): string {
  const base = tweet.text.trim()
  const quotedText = tweet.quotedTweet?.text?.trim().replace(/\s+/g, ' ')
  if (!quotedText) return base

  const snippet = quotedText.slice(0, MAX_QUOTED_TWEET_CONTEXT_CHARS)
  const handle = tweet.quotedTweet?.username?.trim()
  const quoteLabel = handle ? `Quoting @${handle}` : 'Quoting'
  return base ? `${base}\n[${quoteLabel}: ${snippet}]` : `[${quoteLabel}: ${snippet}]`
}

/**
 * Determine whether a tweet is eligible to be sent for AI classification.
 * Respects privacy (never uploads protected accounts) and avoids wasting quota on empty/URL-only posts.
 */
export function shouldSendTweetToAi(
  tweet: Pick<TweetData, 'tweetId' | 'userId' | 'isFollowing' | 'isProtected' | 'text'>,
  currentUserId?: string,
): boolean {
  if (!tweet.tweetId) return false
  if (currentUserId && tweet.userId === currentUserId) return false
  if (tweet.isFollowing) return false
  if (tweet.isProtected) return false

  return shouldSendTextToAi(tweet.text)
}

/**
 * Pick the highest-scoring enabled topic that meets or exceeds its threshold.
 */
export function evaluateAiScores(
  scores: Record<string, number>,
  topics: AiContentConfig['topics'],
  defaultDisplayMode: AiDisplayMode,
): AiMatchDecision | null {
  let best: AiMatchDecision | null = null

  for (const topic of topics) {
    if (!topic.enabled) continue
    const score = scores[topic.id]
    if (typeof score !== 'number' || !Number.isFinite(score)) continue
    if (score < topic.threshold) continue

    if (!best || score > best.score) {
      best = {
        topicId: topic.id,
        topicName: topic.name,
        score,
        displayMode: defaultDisplayMode,
      }
    }
  }

  return best
}
