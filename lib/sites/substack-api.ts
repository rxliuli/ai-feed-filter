export interface SubstackCachedItem {
  /** Stable key matching DOM note/post URL ids: `c-<id>` or `p-<id>` */
  id: string
  kind: 'post' | 'comment'
  text: string
  title?: string
  authorHandle: string
  authorName?: string
  isVerified: boolean
  likeCount?: number
  url?: string
  domain?: string
}

export class SubstackItemCache {
  private map = new Map<string, SubstackCachedItem>()
  private maxSize: number

  constructor(maxSize = 5000) {
    this.maxSize = maxSize
  }

  set(item: SubstackCachedItem): void {
    if (!item.id) return
    if (this.map.has(item.id)) {
      this.map.delete(item.id)
    } else if (this.map.size >= this.maxSize) {
      const oldestKey = this.map.keys().next().value
      if (oldestKey !== undefined) this.map.delete(oldestKey)
    }
    this.map.set(item.id, item)
  }

  get(id: string): SubstackCachedItem | undefined {
    return this.map.get(id)
  }

  ingestResponse(data: unknown): number {
    const items = parseSubstackApiResponse(data)
    for (const item of items) {
      this.set(item)
    }
    return items.length
  }
}

export function isSubstackApiUrl(url: string): boolean {
  return (
    url.includes('/api/v1/reader/feed') ||
    url.includes('/replies') ||
    url.includes('as-feed-item=1') ||
    /\/api\/v1\/(?:reader\/)?comment/.test(url)
  )
}

function extractHostname(url: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    const host = new URL(url).hostname.replace(/^www\./, '')
    return host === 'substack.com' ? undefined : host
  } catch {
    return undefined
  }
}

function parseCommentObj(
  comment: any,
  user: any,
  kind: 'post' | 'comment',
  entityKey?: string,
): SubstackCachedItem | null {
  if (!comment || typeof comment !== 'object') return null
  const rawId = comment.id
  const id = entityKey || (rawId !== undefined && rawId !== null ? `c-${rawId}` : '')
  if (!id) return null

  const text = typeof comment.body === 'string' ? comment.body.trim() : ''
  const authorHandle =
    (typeof user?.handle === 'string' && user.handle) || (typeof comment.handle === 'string' && comment.handle) || ''
  const authorName =
    (typeof user?.name === 'string' && user.name) || (typeof comment.name === 'string' && comment.name) || undefined
  const bestsellerTier = Number(
    user?.bestseller_tier ?? user?.status?.bestsellerTier ?? comment.user_bestseller_tier ?? 0,
  )
  const isVerified = bestsellerTier > 0 || user?.status?.badge?.type === 'bestseller'
  const likeCount = typeof comment.reaction_count === 'number' ? comment.reaction_count : undefined

  return {
    id,
    kind,
    text,
    authorHandle,
    authorName,
    isVerified,
    likeCount,
  }
}

function parseFeedItem(entry: any, out: SubstackCachedItem[]): void {
  if (!entry || typeof entry !== 'object') return
  const entityKey = typeof entry.entity_key === 'string' ? entry.entity_key : undefined
  const users = Array.isArray(entry.context?.users) ? entry.context.users : []
  const primaryUser = users[0]

  if (entry.comment && typeof entry.comment === 'object') {
    const kind: 'post' | 'comment' = entry.context?.type === 'note' ? 'post' : 'comment'
    const parsed = parseCommentObj(entry.comment, primaryUser, kind, entityKey)
    if (parsed) out.push(parsed)
  }

  if (entry.post && typeof entry.post === 'object') {
    const post = entry.post
    const rawId = post.id
    const id = entityKey?.startsWith('p-') ? entityKey : rawId !== undefined ? `p-${rawId}` : ''
    if (id) {
      const title = typeof post.title === 'string' ? post.title.trim() : ''
      const subtitle = typeof post.subtitle === 'string' ? post.subtitle.trim() : ''
      const text = [title, subtitle].filter(Boolean).join('\n')
      const url = typeof post.canonical_url === 'string' ? post.canonical_url : undefined
      const authorHandle = typeof primaryUser?.handle === 'string' ? primaryUser.handle : ''
      const authorName = typeof primaryUser?.name === 'string' ? primaryUser.name : undefined
      const bestsellerTier = Number(primaryUser?.bestseller_tier ?? 0)
      out.push({
        id,
        kind: 'post',
        title: title || undefined,
        text,
        authorHandle,
        authorName,
        isVerified: bestsellerTier > 0,
        likeCount: typeof post.reaction_count === 'number' ? post.reaction_count : undefined,
        url,
        domain: extractHostname(url),
      })
    }
  }
}

function parseCommentBranch(branch: any, out: SubstackCachedItem[]): void {
  if (!branch || typeof branch !== 'object') return
  if (branch.comment && typeof branch.comment === 'object') {
    const parsed = parseCommentObj(branch.comment, branch.user, 'comment')
    if (parsed) {
      // `reaction_count` can live on the branch wrapper or directly on `comment`
      if (parsed.likeCount === undefined && typeof branch.reaction_count === 'number') {
        parsed.likeCount = branch.reaction_count
      }
      out.push(parsed)
    }
  }
  const children = Array.isArray(branch.children)
    ? branch.children
    : Array.isArray(branch.commentBranches)
      ? branch.commentBranches
      : []
  for (const child of children) {
    parseCommentBranch(child, out)
  }
}

/**
 * Parse Substack reader feed (`/api/v1/reader/feed`), note/post replies (`commentBranches`),
 * and single feed-item responses (`?as-feed-item=1`).
 */
export function parseSubstackApiResponse(data: unknown): SubstackCachedItem[] {
  if (!data || typeof data !== 'object') return []
  const obj = data as Record<string, any>
  const out: SubstackCachedItem[] = []

  if (Array.isArray(obj.items)) {
    for (const entry of obj.items) {
      parseFeedItem(entry, out)
    }
  }

  if (Array.isArray(obj.commentBranches)) {
    for (const branch of obj.commentBranches) {
      parseCommentBranch(branch, out)
    }
  }

  if (Array.isArray(obj.comments)) {
    for (const comment of obj.comments) {
      const parsed = parseCommentObj(comment, undefined, 'comment')
      if (parsed) out.push(parsed)
    }
  }

  // Single item response (`?as-feed-item=1`)
  if (typeof obj.entity_key === 'string' && (obj.comment || obj.post)) {
    parseFeedItem(obj, out)
  }

  return out
}
