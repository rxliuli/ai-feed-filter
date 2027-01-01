import type { TweetData } from '@/lib/extract/types'
import { evaluateCondition, evaluateFeedItemCondition } from '@/lib/rules/engine'
import { getRuleFields } from '@/lib/rules/expr'
import type { ActivePlatformId, FeedItem } from '@/lib/sites/types'
import type { AskAiSampleFeedbackItem } from '@/lib/api/filter-server'

export type SerializableTweetData = Omit<TweetData, 'element'>
export type SerializableFeedItem = Omit<FeedItem, 'element'>

export interface AskAiSample {
  id: string
  platform: ActivePlatformId
  title?: string
  summary: string
  author: string
  meta?: string
  tweetData?: SerializableTweetData
  feedItem?: SerializableFeedItem
}

export interface SampleEvaluationReport {
  total: number
  matchedCount: number
  matched: AskAiSample[]
  unmatched: AskAiSample[]
}

const RECENT_SAMPLES_PREFIX = 'ask-ai-recent-samples:'
const MAX_RECENT_SAMPLES = 120

export function detectPlatformFromUrl(url: string | undefined): ActivePlatformId | null {
  if (!url) return null
  try {
    const host = new URL(url).hostname.toLowerCase()
    if (host === 'x.com' || host.endsWith('.x.com') || host === 'twitter.com') return 'x'
    if (host === 'news.ycombinator.com') return 'hackernews'
    if (host === 'reddit.com' || host.endsWith('.reddit.com')) return 'reddit'
    if (host === 'www.youtube.com' || host === 'music.youtube.com' || host === 'm.youtube.com') return 'youtube'
    if (host === 'bsky.app') return 'bluesky'
    if (host === 'www.threads.com' || host === 'www.threads.net' || host === 'threads.com' || host === 'threads.net') {
      return 'threads'
    }
    if (host === 'www.linkedin.com' || host === 'linkedin.com') return 'linkedin'
    if (host === 'substack.com' || host.endsWith('.substack.com')) return 'substack'
    return null
  } catch {
    return null
  }
}

export function feedItemToSample(item: SerializableFeedItem): AskAiSample {
  const title = item.title?.trim() || undefined
  const body = item.text.trim()
  const summary = (title && body && !body.startsWith(title) ? `${title} — ${body}` : title || body || '(empty)').slice(
    0,
    240,
  )
  const metaParts: string[] = []
  if (item.community) metaParts.push(item.community)
  if (item.domain) metaParts.push(item.domain)
  if (typeof item.score === 'number') metaParts.push(`score: ${item.score}`)
  if (item.isPromoted) metaParts.push('promoted')

  return {
    id: item.id,
    platform: item.platform as ActivePlatformId,
    title,
    summary,
    author: item.author.handle || item.author.name || 'unknown',
    meta: metaParts.join(' · ') || undefined,
    feedItem: {
      platform: item.platform,
      id: item.id,
      kind: item.kind,
      title: item.title,
      text: item.text,
      url: item.url,
      domain: item.domain,
      community: item.community,
      author: { ...item.author },
      score: item.score,
      lang: item.lang,
      isPromoted: item.isPromoted,
    },
  }
}

export function tweetDataToSample(tweet: SerializableTweetData): AskAiSample {
  const metaParts: string[] = []
  if (typeof tweet.followerCount === 'number') metaParts.push(`${tweet.followerCount.toLocaleString()} followers`)
  if (tweet.isBlueVerified) metaParts.push('blue')
  if (tweet.isPromoted) metaParts.push('promoted')
  if (tweet.isReply) metaParts.push('reply')
  if (tweet.lang) metaParts.push(tweet.lang)

  return {
    id: tweet.tweetId,
    platform: 'x',
    summary: (tweet.text || '(empty tweet)').slice(0, 240),
    author: `@${tweet.username}`,
    meta: metaParts.join(' · ') || undefined,
    tweetData: { ...tweet },
  }
}

export async function saveRecentPlatformSamples(platform: ActivePlatformId, incoming: AskAiSample[]): Promise<void> {
  if (incoming.length === 0) return
  const key = `${RECENT_SAMPLES_PREFIX}${platform}`
  try {
    const existing = await getRecentPlatformSamples(platform)
    const map = new Map<string, AskAiSample>()
    for (const s of incoming) {
      map.set(s.id, s)
    }
    for (const s of existing) {
      if (!map.has(s.id)) map.set(s.id, s)
    }
    const merged = Array.from(map.values()).slice(0, MAX_RECENT_SAMPLES)
    await browser.storage.local.set({ [key]: merged })
  } catch {
    // Non-fatal
  }
}

export async function getRecentPlatformSamples(platform: ActivePlatformId): Promise<AskAiSample[]> {
  const key = `${RECENT_SAMPLES_PREFIX}${platform}`
  try {
    const res = await browser.storage.local.get(key)
    const raw = res[key]
    return Array.isArray(raw) ? (raw as AskAiSample[]) : []
  } catch {
    return []
  }
}

export function evaluateRuleOnSamples(
  platform: ActivePlatformId,
  condition: string,
  samples: AskAiSample[],
): SampleEvaluationReport {
  const matched: AskAiSample[] = []
  const unmatched: AskAiSample[] = []

  for (const sample of samples) {
    let hit = false
    if (platform === 'x' && sample.tweetData) {
      hit = evaluateCondition(condition, sample.tweetData as TweetData)
    } else if (sample.feedItem) {
      hit = evaluateFeedItemCondition(condition, sample.feedItem)
    }
    if (hit) matched.push(sample)
    else unmatched.push(sample)
  }

  return {
    total: samples.length,
    matchedCount: matched.length,
    matched,
    unmatched,
  }
}

export function extractSampleFeedbackItem(sample: AskAiSample): AskAiSampleFeedbackItem {
  if (sample.platform === 'x' && sample.tweetData) {
    const rawFields = getRuleFields(sample.tweetData)
    const compact: Record<string, unknown> = {
      'tweet.text': sample.tweetData.text.slice(0, 200),
      'tweet.is_reply': rawFields['tweet.is_reply'],
      'tweet.has_links': rawFields['tweet.has_links'],
      'tweet.has_media': rawFields['tweet.has_media'],
      'tweet.lang': rawFields['tweet.lang'],
      'tweet.is_promoted': rawFields['tweet.is_promoted'],
      'user.screen_name': rawFields['user.screen_name'],
      'user.name': rawFields['user.name'],
      'user.description':
        typeof rawFields['user.description'] === 'string'
          ? (rawFields['user.description'] as string).slice(0, 120)
          : null,
      'user.blue_verified': rawFields['user.blue_verified'],
      'user.followers': rawFields['user.followers'],
      'user.following': rawFields['user.following'],
      'user.created_at': rawFields['user.created_at'],
    }
    return { summary: sample.summary, fields: compact }
  }

  const item = sample.feedItem
  return {
    summary: sample.summary,
    fields: item
      ? {
          'item.kind': item.kind,
          'post.title': item.title ?? '',
          'post.text': item.text.slice(0, 200),
          'post.subreddit': item.community ?? null,
          'post.domain': item.domain ?? null,
          'post.url': item.url ?? null,
          'post.score': item.score ?? null,
          'post.points': item.score ?? null,
          'post.lang': item.lang ?? null,
          'post.is_promoted': item.isPromoted ?? false,
          'author.handle': item.author.handle,
          'author.name': item.author.name ?? item.author.handle,
          'author.verified': item.author.verified ?? false,
        }
      : {},
  }
}

export const PLATFORM_PROMPT_EXAMPLES: Record<ActivePlatformId, string[]> = {
  x: [
    'Collapse replies from blue-verified accounts with fewer than 200 followers',
    'Hide promoted tweets or tweets mentioning airdrop / giveaway',
    'Collapse tweets from accounts created less than 30 days ago',
  ],
  reddit: [
    'Collapse posts in r/cryptocurrency with score below 10',
    'Hide promoted ads and posts containing "giveaway" or "airdrop"',
    'Collapse low-score comments (< 2) across Reddit',
  ],
  hackernews: [
    'Collapse Show HN posts with fewer than 20 points',
    'Hide submissions linking to medium.com or substack.com',
    'Collapse posts mentioning "crypto" or "blockchain"',
  ],
  youtube: [
    'Hide spam comments containing "telegram" or "whatsapp"',
    'Collapse unverified comments with 0 likes mentioning "promo"',
  ],
  bluesky: ['Collapse posts mentioning "crypto" or "NFT"', 'Hide posts from handles containing ".bot."'],
  threads: [
    'Hide posts containing "giveaway" or "DM me"',
    'Collapse posts from unverified accounts mentioning "crypto"',
  ],
  linkedin: [
    'Hide promoted posts and posts containing "excited to announce"',
    'Collapse posts with "agree?" or "thoughts?" engagement bait',
  ],
  substack: ['Collapse notes containing "subscribe to my" or "paid tier"', 'Hide notes linking to medium.com'],
}

const daysAgoIso = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()

export const BUILTIN_ASK_AI_SAMPLES: Record<ActivePlatformId, AskAiSample[]> = {
  x: [
    tweetDataToSample({
      tweetId: 'x_1',
      username: 'crypto_airdrop_99',
      displayName: 'Alpha Drops 🚀',
      avatarUrl: '',
      text: 'FREE $SOL AIRDROP! Drop your wallet below and retweet to claim 500 tokens! 🔥',
      bio: 'Web3 alpha & giveaways | DM for promo',
      isBlueVerified: true,
      isVerified: false,
      followerCount: 85,
      followingCount: 1800,
      accountCreatedAt: daysAgoIso(12),
      isReply: true,
      hasLinks: true,
      hasMedia: false,
      lang: 'en',
      isPromoted: false,
    }),
    tweetDataToSample({
      tweetId: 'x_2',
      username: 'promoted_saas',
      displayName: 'CloudScale AI',
      avatarUrl: '',
      text: 'Scale your enterprise workflows 10x faster with our AI platform. Start your free trial today.',
      isBlueVerified: true,
      isVerified: true,
      followerCount: 42000,
      followingCount: 120,
      accountCreatedAt: daysAgoIso(900),
      isReply: false,
      hasLinks: true,
      hasMedia: true,
      lang: 'en',
      isPromoted: true,
    }),
    tweetDataToSample({
      tweetId: 'x_3',
      username: 'alice_dev',
      displayName: 'Alice Chen',
      avatarUrl: '',
      text: 'Just shipped v2.4 of our open-source SQLite query planner — 3x faster joins on large tables. Benchmarks in the blog post.',
      bio: 'Database engineer. Building OSS tools.',
      isBlueVerified: false,
      isVerified: false,
      followerCount: 5400,
      followingCount: 380,
      accountCreatedAt: daysAgoIso(1800),
      isReply: false,
      hasLinks: true,
      hasMedia: false,
      lang: 'en',
      isPromoted: false,
    }),
    tweetDataToSample({
      tweetId: 'x_4',
      username: 'reply_guy_blue',
      displayName: 'Growth Mindset',
      avatarUrl: '',
      text: 'So true! Great insight, totally agree with this thread 👏',
      bio: 'Building in public | AI & SaaS',
      isBlueVerified: true,
      isVerified: false,
      followerCount: 140,
      followingCount: 950,
      accountCreatedAt: daysAgoIso(60),
      isReply: true,
      hasLinks: false,
      hasMedia: false,
      lang: 'en',
      isPromoted: false,
    }),
    tweetDataToSample({
      tweetId: 'x_5',
      username: 'rust_weekly',
      displayName: 'Rust Notes',
      avatarUrl: '',
      text: 'Quick tip: using Cow<str> in your parser avoids unnecessary allocations when most inputs need no escaping.',
      isBlueVerified: false,
      isVerified: false,
      followerCount: 18500,
      followingCount: 210,
      accountCreatedAt: daysAgoIso(1200),
      isReply: false,
      hasLinks: false,
      hasMedia: false,
      lang: 'en',
      isPromoted: false,
    }),
    tweetDataToSample({
      tweetId: 'x_6',
      username: 'fresh_bot_2026',
      displayName: 'News Flash',
      avatarUrl: '',
      text: 'Check out this unbelievable giveaway link in my bio before it expires!',
      isBlueVerified: false,
      isVerified: false,
      followerCount: 12,
      followingCount: 400,
      accountCreatedAt: daysAgoIso(5),
      isReply: false,
      hasLinks: true,
      hasMedia: false,
      lang: 'en',
      isPromoted: false,
    }),
  ],
  reddit: [
    feedItemToSample({
      platform: 'reddit',
      id: 't3_r1',
      kind: 'post',
      title: 'Why this new memecoin will 100x next week',
      text: 'Just launched on DEX, join our airdrop group now!',
      community: 'r/cryptocurrency',
      score: 4,
      isPromoted: false,
      author: { handle: 'moon_shill_99' },
    }),
    feedItemToSample({
      platform: 'reddit',
      id: 't3_r2',
      kind: 'post',
      title: 'Monthly Ethereum protocol research rollup (Nov 2026)',
      text: 'Detailed summary of EIP proposals and client benchmarks.',
      community: 'r/cryptocurrency',
      score: 342,
      isPromoted: false,
      author: { handle: 'eth_researcher' },
    }),
    feedItemToSample({
      platform: 'reddit',
      id: 't3_r3',
      kind: 'post',
      title: 'Build faster with Acme Cloud — $500 free credits',
      text: 'Promoted offer for developers.',
      community: 'r/programming',
      domain: 'acme.cloud',
      score: 0,
      isPromoted: true,
      author: { handle: 'AcmeCloudOfficial' },
    }),
    feedItemToSample({
      platform: 'reddit',
      id: 't3_r4',
      kind: 'post',
      title: 'How we reduced p99 latency from 450ms to 28ms in Go',
      text: 'Walkthrough of profiling, GC tuning, and connection pooling.',
      community: 'r/programming',
      domain: 'engineering.example.com',
      score: 615,
      isPromoted: false,
      author: { handle: 'gopher_jane' },
    }),
    feedItemToSample({
      platform: 'reddit',
      id: 't1_r5',
      kind: 'comment',
      text: 'First! Nobody reads the article anyway lol',
      community: 'r/technology',
      score: -2,
      isPromoted: false,
      author: { handle: 'troll_acct' },
    }),
    feedItemToSample({
      platform: 'reddit',
      id: 't3_r6',
      kind: 'post',
      title: 'Giveaway: Win a free mechanical keyboard',
      text: 'Comment below to enter the giveaway!',
      community: 'r/mechanicalkeyboards',
      score: 8,
      isPromoted: false,
      author: { handle: 'promo_vendor' },
    }),
  ],
  hackernews: [
    feedItemToSample({
      platform: 'hackernews',
      id: 'hn_1',
      kind: 'post',
      title: 'Show HN: Yet another AI wrapper for todo lists',
      text: '',
      domain: 'myaiwrapper.io',
      url: 'https://myaiwrapper.io',
      score: 6,
      author: { handle: 'indie_founder' },
    }),
    feedItemToSample({
      platform: 'hackernews',
      id: 'hn_2',
      kind: 'post',
      title: 'Show HN: Local-first SQLite browser extension for feed filtering',
      text: '',
      domain: 'github.com',
      url: 'https://github.com/example/filter',
      score: 184,
      author: { handle: 'oss_dev' },
    }),
    feedItemToSample({
      platform: 'hackernews',
      id: 'hn_3',
      kind: 'post',
      title: '10 Reasons You Should Rewrite Everything in Microservices',
      text: '',
      domain: 'medium.com',
      url: 'https://medium.com/@guru/microservices',
      score: 14,
      author: { handle: 'blog_poster' },
    }),
    feedItemToSample({
      platform: 'hackernews',
      id: 'hn_4',
      kind: 'post',
      title: 'A deep dive into Linux io_uring internals',
      text: '',
      domain: 'lwn.net',
      url: 'https://lwn.net/Articles/123456/',
      score: 412,
      author: { handle: 'kernel_hacker' },
    }),
    feedItemToSample({
      platform: 'hackernews',
      id: 'hn_5',
      kind: 'post',
      title: 'Why blockchain will transform enterprise supply chains in 2027',
      text: '',
      domain: 'substack.com',
      url: 'https://crypto.substack.com/p/supply-chains',
      score: 9,
      author: { handle: 'web3_writer' },
    }),
    feedItemToSample({
      platform: 'hackernews',
      id: 'hn_6',
      kind: 'comment',
      text: 'Great writeup. We saw similar improvements after moving off shared locks.',
      score: 35,
      author: { handle: 'systems_eng' },
    }),
  ],
  youtube: [
    feedItemToSample({
      platform: 'youtube',
      id: 'yt_1',
      kind: 'comment',
      text: 'Message me on Telegram @crypto_mentor_vip to double your investment fast!!',
      score: 0,
      author: { handle: 'user-spam-882', verified: false },
    }),
    feedItemToSample({
      platform: 'youtube',
      id: 'yt_2',
      kind: 'comment',
      text: 'Contact WhatsApp +1-555-0199 for free trading signals and promo bonus',
      score: 1,
      author: { handle: 'fx_signals_bot', verified: false },
    }),
    feedItemToSample({
      platform: 'youtube',
      id: 'yt_3',
      kind: 'comment',
      text: 'The explanation at 14:20 finally made closures click for me. Thank you!',
      score: 245,
      author: { handle: 'dev_learner', verified: false },
    }),
    feedItemToSample({
      platform: 'youtube',
      id: 'yt_4',
      kind: 'comment',
      text: 'Thanks everyone for watching! Source code link is pinned in the description.',
      score: 1200,
      author: { handle: 'TechChannelOfficial', verified: true },
    }),
    feedItemToSample({
      platform: 'youtube',
      id: 'yt_5',
      kind: 'comment',
      text: 'Check out my channel for free promo codes and giveaways!',
      score: 0,
      author: { handle: 'free_promo_hub', verified: false },
    }),
  ],
  bluesky: [
    feedItemToSample({
      platform: 'bluesky',
      id: 'bsky_1',
      kind: 'post',
      text: 'Claim your free crypto NFT airdrop today before mint closes!',
      score: 2,
      lang: 'en',
      author: { handle: 'drops.bot.bsky.social', name: 'NFT Drops' },
    }),
    feedItemToSample({
      platform: 'bluesky',
      id: 'bsky_2',
      kind: 'post',
      text: 'Morning coffee and refactoring a gnarly state machine into something actually readable.',
      score: 48,
      lang: 'en',
      author: { handle: 'maya.bsky.social', name: 'Maya' },
    }),
    feedItemToSample({
      platform: 'bluesky',
      id: 'bsky_3',
      kind: 'post',
      text: 'New release of our open-source CSS parser with zero dependencies.',
      score: 132,
      lang: 'en',
      url: 'https://github.com/example/css',
      author: { handle: 'dan.dev', name: 'Dan' },
    }),
    feedItemToSample({
      platform: 'bluesky',
      id: 'bsky_4',
      kind: 'post',
      text: 'Automated hourly crypto price alert: BTC +0.1%',
      score: 0,
      lang: 'en',
      author: { handle: 'prices.bot.bsky.social', name: 'Price Bot' },
    }),
  ],
  threads: [
    feedItemToSample({
      platform: 'threads',
      id: 'th_1',
      kind: 'post',
      text: 'HUGE GIVEAWAY! Comment "WIN" and DM me for a chance to get our course free!',
      author: { handle: 'hustle_guru', verified: false },
    }),
    feedItemToSample({
      platform: 'threads',
      id: 'th_2',
      kind: 'post',
      text: 'Shot some 35mm film photos around Kyoto this weekend, really happy with the colors.',
      author: { handle: 'kenji.photo', verified: true },
    }),
    feedItemToSample({
      platform: 'threads',
      id: 'th_3',
      kind: 'post',
      text: 'Just bought more crypto on the dip, who else is loading up?',
      author: { handle: 'altcoin_fan', verified: false },
    }),
    feedItemToSample({
      platform: 'threads',
      id: 'th_4',
      kind: 'post',
      text: 'Anyone have good sci-fi book recommendations similar to Project Hail Mary?',
      author: { handle: 'bookworm_sam', verified: false },
    }),
  ],
  linkedin: [
    feedItemToSample({
      platform: 'linkedin',
      id: 'li_1',
      kind: 'post',
      text: 'I am thrilled and excited to announce that I have joined Acme Corp as VP of Synergy!',
      isPromoted: false,
      author: { handle: 'john-doe', name: 'John Doe' },
    }),
    feedItemToSample({
      platform: 'linkedin',
      id: 'li_2',
      kind: 'post',
      text: 'Boost your B2B pipeline by 300% with AI outreach. Book a demo today.',
      isPromoted: true,
      author: { handle: 'b2b-growth-inc', name: 'B2B Growth Inc.' },
    }),
    feedItemToSample({
      platform: 'linkedin',
      id: 'li_3',
      kind: 'post',
      text: 'Here is what I learned from rejecting a $500k offer. Agree? Thoughts?',
      isPromoted: false,
      author: { handle: 'thought-leader', name: 'Alex Founder' },
    }),
    feedItemToSample({
      platform: 'linkedin',
      id: 'li_4',
      kind: 'post',
      text: 'We are hiring a Staff Frontend Engineer (remote, TypeScript/React). Happy to answer questions in comments.',
      isPromoted: false,
      author: { handle: 'sara-eng', name: 'Sara Lin' },
    }),
  ],
  substack: [
    feedItemToSample({
      platform: 'substack',
      id: 'sub_1',
      kind: 'post',
      text: 'Subscribe to my paid tier today for 20% off — only 48 hours left!',
      domain: 'growth.substack.com',
      author: { handle: 'growth_letter', name: 'Growth Letter' },
    }),
    feedItemToSample({
      platform: 'substack',
      id: 'sub_2',
      kind: 'post',
      text: 'Cross-posting my latest essay from Medium on productivity hacks.',
      domain: 'medium.com',
      url: 'https://medium.com/@writer/hacks',
      author: { handle: 'daily_hacks', name: 'Daily Hacks' },
    }),
    feedItemToSample({
      platform: 'substack',
      id: 'sub_3',
      kind: 'post',
      text: 'Fascinating archival chart showing how transatlantic cable latency evolved from 1866 to 2026.',
      domain: 'historyofcomputing.org',
      author: { handle: 'computing_history', name: 'Computing History' },
    }),
  ],
}
