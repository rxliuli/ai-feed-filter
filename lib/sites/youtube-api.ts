import { parseCompactCount } from './types'

export interface YouTubeApiComment {
  commentId: string
  text: string
  authorHandle: string
  channelId?: string
  isVerified: boolean
  isCurrentUser: boolean
  isCreator: boolean
  isArtist: boolean
  replyLevel: number
  likeCount?: number
}

/**
 * Parse YouTube / YouTube Music InnerTube `/youtubei/v1/next` JSON responses
 * and extract `commentEntityPayload` mutations (plus toolbar like counts when present).
 */
export function parseYouTubeCommentsResponse(json: unknown): YouTubeApiComment[] {
  if (!json || typeof json !== 'object') return []
  const mutations = (json as any)?.frameworkUpdates?.entityBatchUpdate?.mutations
  if (!Array.isArray(mutations)) return []

  // First pass: collect toolbar like counts keyed by toolbarStateKey (or entityKey)
  const likeCountsByKey = new Map<string, number>()
  for (const m of mutations) {
    const toolbar = m?.payload?.engagementToolbarSurfaceEntityPayload ?? m?.payload?.commentSurfaceEntityPayload
    const likeText =
      toolbar?.likeCountA11y ??
      toolbar?.publishedTimeCommand?.innertubeCommand?.likeCount ??
      m?.payload?.engagementToolbarStateEntityPayload?.likeCount
    if (typeof m?.entityKey === 'string' && typeof likeText === 'string') {
      const parsed = parseCompactCount(likeText)
      if (parsed !== undefined) likeCountsByKey.set(m.entityKey, parsed)
    }
  }

  const comments: YouTubeApiComment[] = []
  for (const m of mutations) {
    const payload = m?.payload?.commentEntityPayload
    if (!payload) continue

    const props = payload.properties
    const author = payload.author
    const commentId = typeof props?.commentId === 'string' ? props.commentId.trim() : ''
    const text = typeof props?.content?.content === 'string' ? props.content.content.trim() : ''
    if (!commentId || !text) continue

    const rawHandle =
      (typeof author?.displayName === 'string' && author.displayName) ||
      (typeof props?.authorButtonA11y === 'string' && props.authorButtonA11y) ||
      ''
    const authorHandle = rawHandle.trim().replace(/^@/, '')

    const toolbarLikeRaw =
      payload?.toolbar?.likeCountNotliked ?? payload?.toolbar?.likeCountLiked ?? payload?.toolbar?.likeCountA11y
    const likeCount =
      parseCompactCount(typeof toolbarLikeRaw === 'string' ? toolbarLikeRaw : undefined) ??
      (typeof props?.toolbarStateKey === 'string' ? likeCountsByKey.get(props.toolbarStateKey) : undefined)

    comments.push({
      commentId,
      text,
      authorHandle,
      channelId: typeof author?.channelId === 'string' ? author.channelId : undefined,
      isVerified: Boolean(author?.isVerified),
      isCurrentUser: Boolean(author?.isCurrentUser),
      isCreator: Boolean(author?.isCreator),
      isArtist: Boolean(author?.isArtist),
      replyLevel: typeof props?.replyLevel === 'number' ? props.replyLevel : 0,
      likeCount,
    })
  }

  return comments
}

export class YouTubeCommentCache {
  private map = new Map<string, YouTubeApiComment>()

  addMany(items: YouTubeApiComment[]): void {
    for (const item of items) {
      this.map.set(item.commentId, item)
    }
    // Keep memory bounded on long browsing sessions
    if (this.map.size > 5000) {
      const excess = this.map.size - 4000
      let i = 0
      for (const key of this.map.keys()) {
        this.map.delete(key)
        if (++i >= excess) break
      }
    }
  }

  get(commentId: string): YouTubeApiComment | undefined {
    return this.map.get(commentId)
  }

  get size(): number {
    return this.map.size
  }
}
