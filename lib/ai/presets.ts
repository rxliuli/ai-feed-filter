import type {
  AiDisplayMode,
  AiFilterSettings,
  AiPresetCategory,
  AiSensitivity,
  AiTopicConfig,
  AiTopicCriteria,
  AiWireTopic,
} from './types'

export const SENSITIVITY_THRESHOLDS: Record<AiSensitivity, number> = {
  strict: 0.55,
  balanced: 0.75,
  lenient: 0.9,
}

export const DEFAULT_AI_THRESHOLD = SENSITIVITY_THRESHOLDS.balanced
export const MAX_NEGATIVE_EXAMPLES = 3
export const MAX_AI_TWEET_CHARS = 1500
/** Keep in sync with filter-server's AI_MAX_CUSTOM_TOPICS_PER_REQUEST (Free tier). */
export const MAX_FREE_CUSTOM_AI_TOPICS = 1

export interface BuiltinAiPreset {
  id: string
  category: AiPresetCategory
  /** Monotonic prompt revision; bumping clears stale user negativeExamples from older prompt versions on migration */
  promptRevision: number
  name: string
  description: string
  prompt: string
  criteria?: AiTopicCriteria
}

export interface CustomTopicTemplate {
  id: string
  name: string
  prompt: string
  /** Featured in the Custom Topics empty-state quick-start strip */
  featured?: boolean
}

/**
 * Curated starter templates for Custom Topics (verticals + common real-world user filters).
 * Prefills the Custom Topic editor so users can adopt or tweak without bloating Built-in Topics.
 */
export const CUSTOM_TOPIC_TEMPLATES: readonly CustomTopicTemplate[] = [
  {
    id: 'tpl_sports',
    name: 'Sports & Betting',
    prompt: 'Sports scores, match recaps, team drama, athlete gossip, or sports betting promos',
    featured: true,
  },
  {
    id: 'tpl_entertainment',
    name: 'Entertainment',
    prompt: 'Celebrity gossip, reality TV drama, award show hype, or pop culture fandom arguments',
    featured: true,
  },
  {
    id: 'tpl_gaming',
    name: 'Gaming & Esports',
    prompt: 'Video game news, esports match results, streamer drama, or console war debates',
    featured: true,
  },
  {
    id: 'tpl_finance',
    name: 'Finance Hype',
    prompt: 'Stock pumping, day-trading signals, get-rich-quick investing tips, or options flexing',
    featured: true,
  },
  {
    id: 'tpl_all_ai',
    name: 'All AI & Tech',
    prompt: 'Artificial intelligence, LLMs, ChatGPT, Claude, Gemini, or AI industry news',
    featured: true,
  },
  {
    id: 'tpl_crime_violence',
    name: 'Crime & Violence',
    prompt: 'Graphic violence, sexual assault, murder, or disturbing crime news',
    featured: true,
  },
  {
    id: 'tpl_harassment',
    name: 'Harassment & Hate',
    prompt: 'Hate speech, slurs, harassment, doxxing, or demeaning attacks targeting protected groups',
  },
  {
    id: 'tpl_creator',
    name: 'Specific Creator',
    prompt: 'Posts mentioning or discussing [Creator or Public Figure Name] or their community drama',
  },
]

export const DEFAULT_CUSTOM_TOPIC_CRITERIA: Readonly<Required<AiTopicCriteria>> = {
  true: 'Matches the topic, subject, or "Hide" criteria specified in the filter',
  false:
    'Does not match the filter, falls under an explicit "Keep" exception if stated, or merely criticizes/opposes a targeted hateful group rather than expressing that behavior',
}

/**
 * Built-in topic presets with explicit true/false criteria to minimize false positives.
 * Grouped into Feed Noise (5) and Topics to Mute (3); keep canonical strings in sync with
 * filter-server's `BUILTIN_PRESET_SPECS`.
 * All presets start disabled by default (explicit opt-in: enabling any topic activates AI filtering).
 */
export const BUILTIN_AI_PRESETS: readonly BuiltinAiPreset[] = [
  {
    id: 'rage_bait',
    category: 'noise',
    promptRevision: 1,
    name: 'Rage Bait & Drama',
    description: 'Outrage farming, provocative hot takes, toxic generalizations, and online drama.',
    prompt: 'Is {post} written to provoke anger, outrage, or toxic online drama?',
    criteria: {
      true: 'Uses outrage framing, an us-versus-them enemy, a call to be furious, toxic generalizations, or a deliberately inflammatory claim',
      false: 'States information, frustration, or opinion without trying to provoke anger or drama',
    },
  },
  {
    id: 'engagement_bait',
    category: 'noise',
    promptRevision: 3,
    name: 'Engagement Bait',
    description: 'Reply/retweet giveaways, "comment X to get link", and follow-for-follow farming.',
    prompt: 'Is {post} deliberate engagement bait to farm likes, reposts, replies, clicks, or follows?',
    criteria: {
      true: 'Explicitly asks for likes, reposts, reply/comment keywords, DMs for links, follows, or tags; comment-bait ("who\'s here in 2026/after X?"); or empty clickbait teasers',
      false:
        'Genuine questions, casual chat/greetings/reactions, personal stories inviting discussion, or sharing open-source projects',
    },
  },
  {
    id: 'ai_slop',
    category: 'noise',
    promptRevision: 4,
    name: 'AI Slop & Hype',
    description:
      'Low-effort AI-generated viral threads, formulaic AI reply-bot comments, exaggerated AI hype, and generic tool lists.',
    prompt:
      'Is {post} low-effort AI slop, an AI-style reply-bot comment, exaggerated AI hype, or a viral AI tool/prompt listicle?',
    criteria: {
      true: 'Exaggerated AI hype/clickbait ("10x", easy money, replaces everyone), formulaic emoji-bulleted AI guides or tool/prompt listicles ("prompt/link in comments", ❌/✅, numbered schemes), OR formulaic LLM reply-bot prose: scripted empathy/validation ("这句太真实了", "太懂这种感觉") + forced A-or-B / interviewer engagement questions ("你觉得是A还是B？", "最想验证的…是什么？", "好奇…有没有…？"), polished "not X, but Y" / em-dash aphorisms ("不是…而是…" / "——"), or hollow AI motivational platitudes',
      false:
        'Short casual compliments, praise, or greetings ("great perspective", "congrats", "勇气可嘉", "新年快乐"); blunt human venting, slang, humor/parody, concrete tips/workarounds, genuine troubleshooting questions; genuine AI/tech news, research, official updates, open-source releases, concrete engineering posts, or non-AI ads/finance',
    },
  },
  {
    id: 'self_promo',
    category: 'noise',
    promptRevision: 3,
    name: 'Self-Promo & Ads',
    description: 'Advertisements, ticket resale, course/ebook pitching, affiliate links, and commercial spam.',
    prompt: 'Is {post} an ad, commercial self-promo, ticket resale, course pitch, or affiliate spam?',
    criteria: {
      true: 'Promotes a commercial ad/service, paid course/ebook/product, affiliate/discount code, limited-time sale, or ticket/goods resale ("WTS", "DM to buy")',
      false: 'Personal update, open-source or free beta share, hiring post, changelog/news, or organic mention',
    },
  },
  {
    id: 'nsfw_bait',
    category: 'noise',
    promptRevision: 1,
    name: 'Adult / NSFW Bait',
    description: 'Sexually suggestive bait, adult content promotion, and NSFW link solicitation.',
    prompt: 'Is {post} sexually suggestive bait, adult content promotion, or NSFW link solicitation?',
    criteria: {
      true: 'Promotes adult/NSFW accounts, OnlyFans links, or uses explicit/suggestive bait to drive clicks or DMs',
      false: 'No sexually suggestive bait or adult promotion',
    },
  },
  {
    id: 'politics',
    category: 'topic',
    promptRevision: 1,
    name: 'Politics & Elections',
    description: 'Politicians, parties, elections, government policy debates, and partisan commentary.',
    prompt: 'Is {post} about politics, elections, government policy, or partisan conflict?',
    criteria: {
      true: 'Names politicians, parties, elections, legislation, government action, or takes a partisan side on a contested public issue',
      false: 'No political subject matter, even if the tone is heated',
    },
  },
  {
    id: 'crypto',
    category: 'topic',
    promptRevision: 3,
    name: 'Crypto, NFT & Web3',
    description: 'Cryptocurrency hype, memecoins, NFTs, token launches, airdrops, and trading signals.',
    prompt: 'Is {post} about cryptocurrency, memecoins, NFTs, Web3, DeFi, or blockchain?',
    criteria: {
      true: 'Discusses or promotes crypto (Bitcoin/BTC, ETH, Solana), memecoins, NFTs, airdrops, DeFi, or crypto trading',
      false:
        'Not crypto/blockchain; excludes AI/LLM API tokens or quotas (Claude/Codex/MiMo), game tokens, stocks/fiat, and everyday wallets/payments',
    },
  },
  {
    id: 'spoilers',
    category: 'topic',
    promptRevision: 3,
    name: 'Spoilers',
    description: 'Plot twists, endings, and unreleased story or game leaks for movies, shows, anime, or games.',
    prompt: 'Does {post} reveal plot spoilers, endings, or unreleased leaks for a movie, show, anime, book, or game?',
    criteria: {
      true: 'Specific plot points, deaths, post-credit scenes, twists, endings, or unreleased game/media leaks (characters, datamines)',
      false: 'Impressions, trailers, release dates, spoiler-free warnings, original fanfic, or unrelated anecdotes',
    },
  },
]

export function createDefaultAiSettings(): AiFilterSettings {
  return {
    defaultDisplayMode: 'collapsed',
    useByok: false,
    byokApiKey: '',
    topics: BUILTIN_AI_PRESETS.map((preset) => ({
      id: preset.id,
      name: preset.name,
      description: preset.description,
      presetId: preset.id,
      promptRevision: preset.promptRevision,
      prompt: preset.prompt,
      criteria: preset.criteria,
      enabled: false,
      threshold: DEFAULT_AI_THRESHOLD,
      negativeExamples: [],
      matched: 0,
    })),
  }
}

function normalizeDisplayMode(mode: unknown): AiDisplayMode {
  return mode === 'hidden' ? 'hidden' : 'collapsed'
}

function normalizeDisplayModeOverride(mode: unknown): AiDisplayMode | undefined {
  if (mode === 'hidden') return 'hidden'
  if (mode === 'collapsed' || mode === 'dimmed') return 'collapsed'
  return undefined
}

/** Merge persisted settings with any newly introduced built-in presets without losing user customizations. */
export function mergeWithBuiltinPresets(
  saved?: (Partial<AiFilterSettings> & { enabled?: boolean }) | null,
): AiFilterSettings {
  const defaults = createDefaultAiSettings()
  if (!saved) return defaults

  // Backward compat: if a previous version had the removed master toggle turned off,
  // respect that intent by keeping all topics disabled on migration.
  const legacyMasterDisabled = saved.enabled === false

  const savedById = new Map((saved.topics ?? []).map((t) => [t.id, t]))
  const mergedTopics: AiTopicConfig[] = []

  for (const preset of BUILTIN_AI_PRESETS) {
    const existing = savedById.get(preset.id)
    if (existing) {
      const existingRevision = typeof existing.promptRevision === 'number' ? existing.promptRevision : 1
      const presetUpgraded = existingRevision < preset.promptRevision
      mergedTopics.push({
        ...existing,
        presetId: preset.id,
        promptRevision: preset.promptRevision,
        name: preset.name,
        description: preset.description,
        prompt: preset.prompt,
        criteria: preset.criteria,
        enabled: legacyMasterDisabled ? false : Boolean(existing.enabled),
        threshold: typeof existing.threshold === 'number' ? existing.threshold : DEFAULT_AI_THRESHOLD,
        displayModeOverride: normalizeDisplayModeOverride(existing.displayModeOverride),
        // Reset stale negativeExamples when a built-in preset's prompt revision upgrades so legacy
        // users do not permanently bypass the shared server cache or pay dead false-criteria tokens.
        negativeExamples: presetUpgraded
          ? []
          : Array.isArray(existing.negativeExamples)
            ? existing.negativeExamples
            : [],
        matched: typeof existing.matched === 'number' ? existing.matched : 0,
      })
      savedById.delete(preset.id)
    } else {
      mergedTopics.push({
        id: preset.id,
        name: preset.name,
        description: preset.description,
        presetId: preset.id,
        promptRevision: preset.promptRevision,
        prompt: preset.prompt,
        criteria: preset.criteria,
        enabled: false,
        threshold: DEFAULT_AI_THRESHOLD,
        negativeExamples: [],
        matched: 0,
      })
    }
  }

  // Append user custom topics
  for (const custom of savedById.values()) {
    if (!custom.presetId) {
      mergedTopics.push({
        ...custom,
        enabled: legacyMasterDisabled ? false : Boolean(custom.enabled),
        threshold: typeof custom.threshold === 'number' ? custom.threshold : DEFAULT_AI_THRESHOLD,
        displayModeOverride: normalizeDisplayModeOverride(custom.displayModeOverride),
        negativeExamples: Array.isArray(custom.negativeExamples) ? custom.negativeExamples : [],
        matched: typeof custom.matched === 'number' ? custom.matched : 0,
      })
    }
  }

  const byokEndpoint = typeof saved.byokEndpoint === 'string' ? saved.byokEndpoint.trim() : ''
  const byokModel = typeof saved.byokModel === 'string' ? saved.byokModel.trim() : ''

  return {
    defaultDisplayMode: normalizeDisplayMode(saved.defaultDisplayMode),
    useByok: saved.useByok === true,
    byokApiKey: typeof saved.byokApiKey === 'string' ? saved.byokApiKey : '',
    ...(byokEndpoint ? { byokEndpoint } : {}),
    ...(byokModel ? { byokModel } : {}),
    topics: mergedTopics,
  }
}

export function getSensitivityFromThreshold(threshold: number): AiSensitivity {
  if (threshold <= 0.65) return 'strict'
  if (threshold >= 0.85) return 'lenient'
  return 'balanced'
}

export function normalizeAiTweetText(text: string): string {
  return text.trim().replace(/\s+/g, ' ').slice(0, MAX_AI_TWEET_CHARS)
}

/**
 * Convert an AiTopicConfig (preset or custom + user negative examples) into the unified wire format
 * shared by both SharedServerProvider and ByokTypeSafeProvider.
 */
export function buildWireTopic(topic: AiTopicConfig): AiWireTopic {
  const rawPrompt = topic.prompt.trim()
  const hasPostPlaceholder = rawPrompt.includes('{post}')
  const instructions = hasPostPlaceholder ? rawPrompt : `Should {post} be hidden by this filter: ${rawPrompt}?`

  const cleanedExamples = topic.negativeExamples
    .map((ex) => ex.trim().replace(/\s+/g, ' ').slice(0, 200))
    .filter(Boolean)
    .slice(0, MAX_NEGATIVE_EXAMPLES)

  const baseTrue = topic.criteria?.true?.trim() || (hasPostPlaceholder ? undefined : DEFAULT_CUSTOM_TOPIC_CRITERIA.true)
  const baseFalse =
    topic.criteria?.false?.trim() || (hasPostPlaceholder ? undefined : DEFAULT_CUSTOM_TOPIC_CRITERIA.false)

  let falseCriteria = baseFalse ?? ''
  if (cleanedExamples.length > 0) {
    const suffix = `Do not flag posts similar to these user-approved examples: ${cleanedExamples.map((e, i) => `(${i + 1}) "${e}"`).join('; ')}`
    falseCriteria = falseCriteria ? `${falseCriteria}. ${suffix}` : suffix
  }

  const criteria: AiTopicCriteria = {}
  if (baseTrue) criteria.true = baseTrue
  if (falseCriteria) criteria.false = falseCriteria

  return {
    id: topic.id,
    instructions,
    ...(criteria.true || criteria.false ? { criteria } : {}),
  }
}

export function canonicalizeWireTopic(wire: AiWireTopic): string {
  return JSON.stringify({
    i: wire.instructions.trim(),
    t: wire.criteria?.true?.trim() ?? '',
    f: wire.criteria?.false?.trim() ?? '',
  })
}

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input)
  const hashBuffer = await crypto.subtle.digest('SHA-256', data)
  const bytes = new Uint8Array(hashBuffer)
  let hex = ''
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, '0')
  }
  return hex
}

/** Content-addressed cache key: sha256([providerScope ::] normalizedText :: canonicalTopicSpec). */
export async function computeAiPairCacheKey(
  normalizedText: string,
  canonicalTopic: string,
  providerScope?: string,
): Promise<string> {
  const payload = providerScope
    ? `${providerScope}::${normalizedText}::${canonicalTopic}`
    : `${normalizedText}::${canonicalTopic}`
  return sha256Hex(payload)
}

/** Deterministic signature of active topic definitions for content-script memory cache invalidation. */
export function computeTopicsSignature(topics: AiTopicConfig[]): string {
  const active = topics
    .filter((t) => t.enabled)
    .map((t) => ({ id: t.id, spec: canonicalizeWireTopic(buildWireTopic(t)) }))
    .sort((a, b) => a.id.localeCompare(b.id))
  return JSON.stringify(active)
}
