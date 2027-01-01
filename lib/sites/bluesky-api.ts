export interface BlueskyApiPost {
  /** `${authorHandle}/${rkey}` — matches DOM item ID */
  id: string
  uri: string
  rkey: string
  authorHandle: string
  authorName?: string
  authorDid?: string
  text: string
  lang?: string
  likeCount?: number
  repostCount?: number
  replyCount?: number
  isFollowing: boolean
  url: string
}

function extractPostView(post: any): BlueskyApiPost | null {
  if (!post || typeof post !== 'object') return null
  const uri = typeof post.uri === 'string' ? post.uri : ''
  const rkey = uri.split('/').pop() ?? ''
  const author = post.author
  const authorHandle = typeof author?.handle === 'string' ? author.handle.trim() : ''
  const record = post.record
  const text = typeof record?.text === 'string' ? record.text.trim() : ''
  if (!rkey || !authorHandle || !text) return null

  const langs = Array.isArray(record?.langs) ? record.langs : []
  const lang = typeof langs[0] === 'string' ? langs[0] : undefined

  return {
    id: `${authorHandle}/${rkey}`,
    uri,
    rkey,
    authorHandle,
    authorName:
      typeof author?.displayName === 'string' && author.displayName.trim() ? author.displayName.trim() : undefined,
    authorDid: typeof author?.did === 'string' ? author.did : undefined,
    text,
    lang,
    likeCount: typeof post.likeCount === 'number' ? post.likeCount : undefined,
    repostCount: typeof post.repostCount === 'number' ? post.repostCount : undefined,
    replyCount: typeof post.replyCount === 'number' ? post.replyCount : undefined,
    isFollowing: Boolean(author?.viewer?.following),
    url: `https://bsky.app/profile/${authorHandle}/post/${rkey}`,
  }
}

function walkThread(node: any, out: BlueskyApiPost[]): void {
  if (!node || typeof node !== 'object') return
  const parsed = extractPostView(node.post)
  if (parsed) out.push(parsed)
  if (node.parent) walkThread(node.parent, out)
  if (Array.isArray(node.replies)) {
    for (const r of node.replies) walkThread(r, out)
  }
}

/**
 * Parse Bluesky AT Protocol `/xrpc/app.bsky.feed.*` JSON responses
 * (`getTimeline`, `getAuthorFeed`, `getFeed`, `getListFeed`, `searchPosts`, `getPostThread`).
 */
export function parseBlueskyFeedResponse(json: unknown): BlueskyApiPost[] {
  if (!json || typeof json !== 'object') return []
  const data = json as any
  const results: BlueskyApiPost[] = []

  if (Array.isArray(data.feed)) {
    for (const entry of data.feed) {
      const main = extractPostView(entry?.post)
      if (main) results.push(main)
      const parent = extractPostView(entry?.reply?.parent)
      if (parent) results.push(parent)
      const root = extractPostView(entry?.reply?.root)
      if (root) results.push(root)
    }
  }

  if (Array.isArray(data.posts)) {
    for (const p of data.posts) {
      const parsed = extractPostView(p)
      if (parsed) results.push(parsed)
    }
  }

  if (data.thread) {
    walkThread(data.thread, results)
  }

  return results
}

export class BlueskyPostCache {
  private map = new Map<string, BlueskyApiPost>()

  addMany(items: BlueskyApiPost[]): void {
    for (const item of items) {
      this.map.set(item.id, item)
    }
    if (this.map.size > 5000) {
      const excess = this.map.size - 4000
      let i = 0
      for (const key of this.map.keys()) {
        this.map.delete(key)
        if (++i >= excess) break
      }
    }
  }

  get(id: string): BlueskyApiPost | undefined {
    return this.map.get(id)
  }

  get size(): number {
    return this.map.size
  }
}
