import { describe, it, expect, vi } from 'vitest'
import { validateRuleDraft } from './validator'
import {
  BUILTIN_ASK_AI_SAMPLES,
  detectPlatformFromUrl,
  evaluateRuleOnSamples,
  extractSampleFeedbackItem,
} from './samples'
import {
  collectPlatformSamples,
  fetchHackerNewsMultiPageSamples,
  fetchRedditMultiPageSamples,
  parseHnHtmlSamples,
  parseRedditJsonSamples,
  resolveHnListingPath,
  resolveRedditListingPath,
} from './multipage'
import {
  applyBuiltinAiTopicCard,
  applyCustomAiTopicCard,
  applyRuleCard,
  rollbackAiTopicCard,
  rollbackRuleCard,
  type AiTopicStoreDeps,
  type RuleCardStoreDeps,
} from './apply-card'
import { runAskAiAgentLoop, type AgentStepLog } from './agent'
import type { CustomRule, FilterRule, RuleConfig } from '@/lib/rules/types'
import type { AiFilterSettings } from '@/lib/ai/types'
import { BUILTIN_AI_PRESETS } from '@/lib/ai/presets'

function buildHnPageHtml(
  posts: Array<{ id: string; title: string; domain?: string; score?: number; author?: string }>,
) {
  const rows = posts
    .map(
      (p, i) => `
      <tr class="athing submission" id="${p.id}">
        <td class="title"><span class="rank">${i + 1}.</span></td>
        <td class="title"><span class="titleline"><a href="https://${p.domain ?? 'example.com'}/${p.id}">${p.title}</a>${
          p.domain ? `<span class="sitebit"> (<span class="sitestr">${p.domain}</span>)</span>` : ''
        }</span></td>
      </tr>
      <tr>
        <td colspan="2"></td>
        <td class="subtext">
          ${p.score !== undefined ? `<span class="score">${p.score} points</span>` : ''}
          by <a href="user?id=${p.author ?? 'alice'}" class="hnuser">${p.author ?? 'alice'}</a>
        </td>
      </tr>`,
    )
    .join('\n')
  return `<!doctype html><html><body><table id="hnmain"><tbody>${rows}</tbody></table></body></html>`
}

describe('Ask AI rule validator', () => {
  it('accepts valid X and non-X expressions', () => {
    const xRes = validateRuleDraft('x', 'tweet.is_reply && user.blue_verified && user.followers < 200', 'mark')
    expect(xRes.valid).toBe(true)
    expect(xRes.fields).toEqual(expect.arrayContaining(['tweet.is_reply', 'user.blue_verified', 'user.followers']))

    const redditRes = validateRuleDraft('reddit', "post.subreddit contains 'cryptocurrency' && post.score < 10", 'mark')
    expect(redditRes.valid).toBe(true)
    expect(redditRes.fields).toEqual(expect.arrayContaining(['post.subreddit', 'post.score']))
  })

  it('rejects cross-platform field misuse', () => {
    const redditWithTweet = validateRuleDraft('reddit', "tweet.text contains 'spam'", 'mark')
    expect(redditWithTweet.valid).toBe(false)
    expect(redditWithTweet.errors[0]).toContain('tweet.text')

    const xWithPost = validateRuleDraft('x', "post.subreddit == 'r/cryptocurrency'", 'mark')
    expect(xWithPost.valid).toBe(false)
    expect(xWithPost.errors[0]).toContain('post.subreddit')
  })

  it('rejects syntax errors, unknown functions, and invalid block actions', () => {
    expect(validateRuleDraft('x', "tweet.text contains 'unterminated", 'mark').valid).toBe(false)
    expect(validateRuleDraft('x', "regex_match(tweet.text, 'foo')", 'mark').valid).toBe(false)
    expect(validateRuleDraft('hackernews', 'post.points < 10', 'block').valid).toBe(false)
    expect(validateRuleDraft('x', "user.based_in == 'US'", 'block').valid).toBe(false)
    expect(validateRuleDraft('x', "user.based_in == 'US'", 'hide').valid).toBe(true)
  })
})

describe('Ask AI samples and dry-run evaluator', () => {
  it('evaluates Reddit rule accurately against built-in samples', () => {
    const report = evaluateRuleOnSamples(
      'reddit',
      "post.subreddit contains 'cryptocurrency' && post.score < 10",
      BUILTIN_ASK_AI_SAMPLES.reddit,
    )
    expect(report.total).toBe(BUILTIN_ASK_AI_SAMPLES.reddit.length)
    expect(report.matchedCount).toBe(1)
    expect(report.matched[0]?.id).toBe('t3_r1')
  })

  it('evaluates X rule accurately against built-in samples', () => {
    const report = evaluateRuleOnSamples(
      'x',
      'tweet.is_reply && user.blue_verified && user.followers < 200',
      BUILTIN_ASK_AI_SAMPLES.x,
    )
    expect(report.matchedCount).toBe(2)
    expect(report.matched.map((m) => m.id)).toEqual(expect.arrayContaining(['x_1', 'x_4']))
  })

  it('evaluates HN rule accurately against built-in samples', () => {
    const report = evaluateRuleOnSamples(
      'hackernews',
      "post.title contains 'Show HN' && post.points < 20",
      BUILTIN_ASK_AI_SAMPLES.hackernews,
    )
    expect(report.matchedCount).toBe(1)
    expect(report.matched[0]?.id).toBe('hn_1')
  })

  it('detects all 8 supported platforms from tab URLs', () => {
    expect(detectPlatformFromUrl('https://x.com/home')).toBe('x')
    expect(detectPlatformFromUrl('https://news.ycombinator.com/newest')).toBe('hackernews')
    expect(detectPlatformFromUrl('https://www.reddit.com/r/cryptocurrency')).toBe('reddit')
    expect(detectPlatformFromUrl('https://www.youtube.com/watch?v=123')).toBe('youtube')
    expect(detectPlatformFromUrl('https://bsky.app/profile/alice.bsky.social')).toBe('bluesky')
    expect(detectPlatformFromUrl('https://www.threads.com/@user')).toBe('threads')
    expect(detectPlatformFromUrl('https://www.linkedin.com/feed/')).toBe('linkedin')
    expect(detectPlatformFromUrl('https://substack.com/home')).toBe('substack')
    expect(detectPlatformFromUrl('https://example.com')).toBeNull()
  })

  it('extracts structured feedback fields for both X and FeedItem samples', () => {
    const xFeedback = extractSampleFeedbackItem(BUILTIN_ASK_AI_SAMPLES.x[0]!)
    expect(xFeedback.fields['user.screen_name']).toBe('crypto_airdrop_99')
    expect(xFeedback.fields['user.blue_verified']).toBe(true)

    const redditFeedback = extractSampleFeedbackItem(BUILTIN_ASK_AI_SAMPLES.reddit[0]!)
    expect(redditFeedback.fields['post.subreddit']).toBe('r/cryptocurrency')
    expect(redditFeedback.fields['post.score']).toBe(4)
  })
})

describe('Multi-page sample collector (HN & Reddit)', () => {
  it('parses HN HTML submissions including entities, domain, score, and author (with or without hnuser class)', () => {
    const html = buildHnPageHtml([
      {
        id: '9001',
        title: 'Anthropic releases Opus 5.6 &amp; Sonnet updates',
        domain: 'anthropic.com',
        score: 312,
        author: 'pg',
      },
      { id: '9002', title: 'SQLite query planner internals', domain: 'sqlite.org', score: 145, author: 'drh' },
    ]).replace('class="hnuser">drh</a>', '>drh</a>')
    const samples = parseHnHtmlSamples(html)
    expect(samples).toHaveLength(2)
    expect(samples[0]).toMatchObject({
      id: '9001',
      platform: 'hackernews',
      title: 'Anthropic releases Opus 5.6 & Sonnet updates',
      author: 'pg',
    })
    expect(samples[0]?.feedItem?.domain).toBe('anthropic.com')
    expect(samples[0]?.feedItem?.score).toBe(312)
    expect(samples[1]?.author).toBe('drh')
  })

  it('fetches and deduplicates multiple Hacker News pages and preserves listing path', async () => {
    expect(resolveHnListingPath('https://news.ycombinator.com/newest')).toBe('/newest')
    expect(resolveHnListingPath('https://news.ycombinator.com/item?id=123')).toBe('/news')

    const requestedUrls: string[] = []
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      requestedUrls.push(url)
      if (url.includes('p=1')) {
        return new Response(
          buildHnPageHtml([
            { id: '1', title: 'Claude Code tips', domain: 'anthropic.com', score: 120 },
            { id: '2', title: 'Rust compiler speedups', domain: 'rust-lang.org', score: 250 },
          ]),
          { status: 200 },
        )
      }
      if (url.includes('p=2')) {
        return new Response(
          buildHnPageHtml([
            { id: '2', title: 'Rust compiler speedups', domain: 'rust-lang.org', score: 250 }, // duplicate across pages
            { id: '3', title: 'Benchmarking Opus 5.6 on SWE-bench', domain: 'bench.dev', score: 88 },
          ]),
          { status: 200 },
        )
      }
      return new Response(
        buildHnPageHtml([{ id: '4', title: 'Why Haiku is fast for classification', domain: 'blog.dev', score: 45 }]),
        { status: 200 },
      )
    }

    const res = await fetchHackerNewsMultiPageSamples({
      pages: 3,
      activeUrl: 'https://news.ycombinator.com/show',
      fetchFn: mockFetch,
    })

    expect(requestedUrls).toEqual([
      'https://news.ycombinator.com/show?p=1',
      'https://news.ycombinator.com/show?p=2',
      'https://news.ycombinator.com/show?p=3',
    ])
    expect(res.pagesFetched).toEqual([1, 2, 3])
    expect(res.samples.map((s) => s.id)).toEqual(['1', '2', '3', '4'])
  })

  it('fetches and paginates Reddit JSON feeds via after cursor', async () => {
    expect(resolveRedditListingPath('https://www.reddit.com/r/LocalLLaMA/hot')).toBe('/r/LocalLLaMA')
    expect(resolveRedditListingPath('https://example.com')).toBe('/r/popular')

    const parsedOne = parseRedditJsonSamples({
      data: {
        after: 't3_next',
        children: [
          {
            kind: 't3',
            data: {
              name: 't3_a1',
              title: 'New open weights model benchmarks',
              selftext: 'Detailed evals inside',
              subreddit_name_prefixed: 'r/LocalLLaMA',
              author: 'ml_dev',
              score: 420,
            },
          },
        ],
      },
    })
    expect(parsedOne.after).toBe('t3_next')
    expect(parsedOne.samples[0]?.feedItem?.community).toBe('r/LocalLLaMA')

    const urls: string[] = []
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      urls.push(url)
      if (!url.includes('after=')) {
        return new Response(
          JSON.stringify({
            data: {
              after: 't3_p1_end',
              children: [{ kind: 't3', data: { name: 't3_1', title: 'Post 1', subreddit: 'LocalLLaMA', score: 12 } }],
            },
          }),
        )
      }
      return new Response(
        JSON.stringify({
          data: {
            after: null,
            children: [{ kind: 't3', data: { name: 't3_2', title: 'Post 2', subreddit: 'LocalLLaMA', score: 90 } }],
          },
        }),
      )
    }

    const res = await fetchRedditMultiPageSamples({
      pages: 2,
      activeUrl: 'https://www.reddit.com/r/LocalLLaMA/',
      fetchFn: mockFetch,
    })
    expect(urls).toHaveLength(2)
    expect(urls[1]).toContain('after=t3_p1_end')
    expect(res.samples.map((s) => s.id)).toEqual(['t3_1', 't3_2'])
  })

  it('collectPlatformSamples merges live + multipage and falls back to builtin only when empty', async () => {
    const savedCalls: number[] = []
    const liveSample = BUILTIN_ASK_AI_SAMPLES.hackernews[0]!
    const res = await collectPlatformSamples({
      platform: 'hackernews',
      pages: 2,
      getLiveSamples: async () => [liveSample],
      getRecentSamples: async () => [],
      saveRecentSamples: async (_p, s) => {
        savedCalls.push(s.length)
      },
      fetchFn: async () =>
        new Response(buildHnPageHtml([{ id: 'hn_live_2', title: 'Fresh page post', score: 50 }]), { status: 200 }),
    })

    expect(res.origin).toBe('live_and_multipage')
    expect(res.totalCount).toBe(2)
    expect(savedCalls).toEqual([2])

    const fallbackRes = await collectPlatformSamples({
      platform: 'x',
      getLiveSamples: async () => [],
      getRecentSamples: async () => [],
      saveRecentSamples: async () => {},
    })
    expect(fallbackRes.origin).toBe('builtin')
    expect(fallbackRes.totalCount).toBe(BUILTIN_ASK_AI_SAMPLES.x.length)
  })
})

describe('Rule & AI topic in-place update + rollback helpers', () => {
  function createMockRuleStore(initial: Array<{ rule: CustomRule; config: RuleConfig }> = []) {
    const rulesMap = new Map<string, CustomRule>()
    const configsMap = new Map<string, RuleConfig>()
    const notifications: string[] = []
    for (const item of initial) {
      rulesMap.set(item.rule.id, { ...item.rule })
      configsMap.set(item.rule.id, { ...item.config })
    }
    const deps: RuleCardStoreDeps = {
      getCustomRule: async (id) => rulesMap.get(id),
      getMergedRules: async () =>
        Array.from(rulesMap.values()).map((r): FilterRule => {
          const cfg = configsMap.get(r.id) ?? { enabled: true }
          return {
            ...r,
            enabled: cfg.enabled,
            defaultAction: r.action,
            actionOverride: cfg.actionOverride,
            action: cfg.actionOverride ?? r.action,
            stats: { matched: 0 },
          }
        }),
      addCustomRule: async (rule, config) => {
        rulesMap.set(rule.id, { ...rule })
        configsMap.set(rule.id, { ...config })
      },
      updateCustomRule: async (rule) => {
        rulesMap.set(rule.id, { ...rule })
      },
      deleteCustomRule: async (id) => {
        rulesMap.delete(id)
        configsMap.delete(id)
      },
      setRuleConfig: async (id, patch) => {
        configsMap.set(id, { ...(configsMap.get(id) ?? { enabled: true }), ...patch })
      },
      notifyChange: async (type) => {
        if (type) notifications.push(type)
      },
    }
    return { deps, rulesMap, configsMap, notifications }
  }

  it('updates an existing local rule in place without duplicating and rolls back cleanly', async () => {
    const store = createMockRuleStore([
      {
        rule: {
          id: 'rule_hn_1',
          platform: 'hackernews',
          name: 'Hide Claude',
          action: 'mark',
          condition: "post.title contains 'claude'",
          source: { type: 'local' },
        },
        config: { enabled: true, actionOverride: 'hide' },
      },
    ])

    const res = await applyRuleCard(
      {
        kind: 'rule',
        mode: 'update',
        targetId: 'rule_hn_1',
        enabled: true,
        platform: 'hackernews',
        name: 'Hide Claude & Models',
        action: 'mark',
        condition: "post.title contains 'claude' || post.title contains 'opus' || post.title contains 'sonnet'",
      },
      store.deps,
    )

    expect(res.mode).toBe('update')
    expect(store.rulesMap.size).toBe(1)
    expect(store.rulesMap.get('rule_hn_1')?.condition).toContain('opus')
    expect(store.configsMap.get('rule_hn_1')?.actionOverride).toBeUndefined()

    await rollbackRuleCard(res.rollback, store.deps)
    expect(store.rulesMap.size).toBe(1)
    expect(store.rulesMap.get('rule_hn_1')?.name).toBe('Hide Claude')
    expect(store.rulesMap.get('rule_hn_1')?.condition).toBe("post.title contains 'claude'")
    expect(store.configsMap.get('rule_hn_1')?.actionOverride).toBe('hide')
  })

  it('prevents editing condition on subscribed rules and supports create + undo rollback', async () => {
    const store = createMockRuleStore([
      {
        rule: {
          id: 'sub_rule_1',
          platform: 'x',
          name: 'Community List',
          action: 'mark',
          condition: "tweet.text contains 'scam'",
          source: { type: 'subscribed', remoteId: 'rem_1' },
        },
        config: { enabled: true },
      },
    ])

    await expect(
      applyRuleCard(
        {
          kind: 'rule',
          mode: 'update',
          targetId: 'sub_rule_1',
          platform: 'x',
          name: 'Community List',
          action: 'mark',
          condition: "tweet.text contains 'changed'",
        },
        store.deps,
      ),
    ).rejects.toThrow(/Subscribed rules/)

    const created = await applyRuleCard(
      {
        kind: 'rule',
        mode: 'create',
        platform: 'hackernews',
        name: 'New HN Rule',
        action: 'mark',
        condition: 'post.score < 10',
      },
      store.deps,
    )
    expect(store.rulesMap.size).toBe(2)
    await rollbackRuleCard(created.rollback, store.deps)
    expect(store.rulesMap.size).toBe(1)
  })

  it('updates custom and built-in AI topics in place and rolls back cleanly', async () => {
    let currentSettings: AiFilterSettings = {
      defaultDisplayMode: 'collapsed',
      useByok: false,
      byokApiKey: '',
      topics: [
        ...BUILTIN_AI_PRESETS.map((p) => ({
          id: p.id,
          presetId: p.id,
          name: p.name,
          description: p.description,
          prompt: p.prompt,
          enabled: false,
          threshold: 0.75,
          negativeExamples: [],
          matched: 0,
        })),
        {
          id: 'custom_anthropic_1',
          name: 'Claude Hype',
          description: 'Filter Claude hype',
          prompt: 'Is {post} about Claude?',
          enabled: true,
          threshold: 0.75,
          negativeExamples: ['Keep benchmark paper'],
          matched: 12,
        },
      ],
    }

    const aiDeps: AiTopicStoreDeps = {
      getAiSettings: async () => currentSettings,
      saveAiSettings: async (next) => {
        currentSettings = next
      },
      notifyChange: async () => {},
    }

    const updatedCustom = await applyCustomAiTopicCard(
      {
        kind: 'custom_ai_topic',
        mode: 'update',
        targetId: 'custom_anthropic_1',
        name: 'Anthropic & Claude Models',
        prompt: 'Is {post} about Anthropic, Claude, Opus, Sonnet, or Haiku?',
        criteria: { true: 'Mentions Claude/Anthropic models', false: 'Other engineering topics' },
      },
      aiDeps,
    )
    expect(updatedCustom.mode).toBe('update')
    expect(currentSettings.topics.filter((t) => !t.presetId)).toHaveLength(1)
    expect(updatedCustom.topic.matched).toBe(12)
    expect(updatedCustom.topic.negativeExamples).toEqual(['Keep benchmark paper'])

    await rollbackAiTopicCard(updatedCustom.rollback, aiDeps)
    expect(currentSettings.topics.find((t) => t.id === 'custom_anthropic_1')?.prompt).toBe('Is {post} about Claude?')

    const enabledBuiltin = await applyBuiltinAiTopicCard(
      { kind: 'builtin_ai_topic', topicId: 'ai_slop', enabled: true, threshold: 0.85 },
      aiDeps,
    )
    expect(currentSettings.topics.find((t) => t.id === 'ai_slop')).toMatchObject({ enabled: true, threshold: 0.85 })
    await rollbackAiTopicCard(enabledBuiltin.rollback, aiDeps)
    expect(currentSettings.topics.find((t) => t.id === 'ai_slop')).toMatchObject({ enabled: false, threshold: 0.75 })
  })
})

describe('Ask AI client Agent Loop orchestrator', () => {
  it('runs multi-step inspect -> multipage fetch -> evaluate -> refine -> update loop and surfaces false negatives', async () => {
    const hnPosts = [
      { id: 'hn1', title: 'Claude 4.5 coding tips', domain: 'anthropic.com', score: 210 },
      { id: 'hn2', title: 'Why Opus 5.6 excels at refactoring', domain: 'blog.dev', score: 150 },
      { id: 'hn3', title: 'Comparing Sonnet and Haiku latency', domain: 'bench.io', score: 95 },
      { id: 'hn4', title: 'PostgreSQL 18 vacuum improvements', domain: 'postgresql.org', score: 320 },
    ]
    const samples = parseHnHtmlSamples(buildHnPageHtml(hnPosts))

    const stepSnapshots: AgentStepLog[][] = []
    let evalCallCount = 0
    const serverRequests: any[] = []

    const askAiStep = vi.fn(async (body: any) => {
      serverRequests.push(body)
      if (serverRequests.length === 1) {
        return {
          status: 'tool_calls' as const,
          runId: 'run_1',
          continuationToken: 'tok_1',
          step: 1,
          maxSteps: 6,
          toolCalls: [
            { id: 'c1', name: 'list_rules' as const, arguments: { platform: 'hackernews' } },
            { id: 'c2', name: 'fetch_samples' as const, arguments: { platform: 'hackernews', pages: 3 } },
          ],
          assistantMessage: {
            role: 'assistant' as const,
            content: null,
            tool_calls: [
              {
                id: 'c1',
                type: 'function' as const,
                function: { name: 'list_rules' as const, arguments: '{"platform":"hackernews"}' },
              },
              {
                id: 'c2',
                type: 'function' as const,
                function: { name: 'fetch_samples' as const, arguments: '{"platform":"hackernews","pages":3}' },
              },
            ],
          },
          usage: { used: 1, limit: 50, remaining: 49, resetAt: '2099-01-01T00:00:00Z' },
        }
      }

      if (serverRequests.length === 2) {
        return {
          status: 'tool_calls' as const,
          runId: 'run_1',
          continuationToken: 'tok_2',
          step: 2,
          maxSteps: 6,
          toolCalls: [
            {
              id: 'c3',
              name: 'evaluate_rule' as const,
              arguments: {
                platform: 'hackernews',
                condition: "post.title contains 'claude'",
                watchTerms: ['claude', 'opus', 'sonnet', 'haiku'],
              },
            },
          ],
          assistantMessage: {
            role: 'assistant' as const,
            content: null,
            tool_calls: [
              {
                id: 'c3',
                type: 'function' as const,
                function: {
                  name: 'evaluate_rule' as const,
                  arguments: JSON.stringify({
                    platform: 'hackernews',
                    condition: "post.title contains 'claude'",
                    watchTerms: ['claude', 'opus', 'sonnet', 'haiku'],
                  }),
                },
              },
            ],
          },
          usage: { used: 1, limit: 50, remaining: 49, resetAt: '2099-01-01T00:00:00Z' },
        }
      }

      if (serverRequests.length === 3) {
        // Inspect the tool result from c3 to verify potentialFalseNegatives were surfaced to the LLM
        const lastTool = body.agentMessages.at(-1)
        const parsedEval = JSON.parse(lastTool.content)
        expect(parsedEval.matchedCount).toBe(1)
        expect(parsedEval.potentialFalseNegatives.map((x: any) => x.id)).toEqual(['hn2', 'hn3'])
        evalCallCount++

        return {
          status: 'tool_calls' as const,
          runId: 'run_1',
          continuationToken: 'tok_3',
          step: 3,
          maxSteps: 6,
          toolCalls: [
            {
              id: 'c4',
              name: 'evaluate_rule' as const,
              arguments: {
                platform: 'hackernews',
                condition:
                  "post.title contains 'claude' || post.title contains 'opus' || post.title contains 'sonnet' || post.title contains 'haiku'",
                watchTerms: ['claude', 'opus', 'sonnet', 'haiku'],
              },
            },
          ],
          assistantMessage: {
            role: 'assistant' as const,
            content: null,
            tool_calls: [
              {
                id: 'c4',
                type: 'function' as const,
                function: {
                  name: 'evaluate_rule' as const,
                  arguments: JSON.stringify({
                    platform: 'hackernews',
                    condition:
                      "post.title contains 'claude' || post.title contains 'opus' || post.title contains 'sonnet' || post.title contains 'haiku'",
                    watchTerms: ['claude', 'opus', 'sonnet', 'haiku'],
                  }),
                },
              },
            ],
          },
          usage: { used: 1, limit: 50, remaining: 49, resetAt: '2099-01-01T00:00:00Z' },
        }
      }

      // Final step: verify refined condition caught all 3 targets with 0 misses
      const refinedEval = JSON.parse(body.agentMessages.at(-1).content)
      expect(refinedEval.matchedCount).toBe(3)
      expect(refinedEval.potentialFalseNegatives).toBeUndefined()

      return {
        status: 'final' as const,
        reply: 'Verified on 4 HN posts across pages 1–3: matched 3 posts (Claude, Opus 5.6, Sonnet/Haiku).',
        cards: [
          {
            kind: 'rule' as const,
            mode: 'update' as const,
            targetId: 'rule_hn_existing',
            platform: 'hackernews' as const,
            name: 'Hide Claude / Anthropic',
            action: 'mark' as const,
            condition:
              "post.title contains 'claude' || post.title contains 'opus' || post.title contains 'sonnet' || post.title contains 'haiku'",
          },
        ],
        retries: 0,
        usage: { used: 1, limit: 50, remaining: 49, resetAt: '2099-01-01T00:00:00Z' },
      }
    })

    const result = await runAskAiAgentLoop({
      messages: [{ role: 'user', content: 'Update my HN Claude rule to cover Opus/Sonnet/Haiku too' }],
      activePlatform: 'hackernews',
      onStepUpdate: (s) => stepSnapshots.push(s),
      deps: {
        askAiStep,
        getMergedRules: async () => [
          {
            id: 'rule_hn_existing',
            platform: 'hackernews',
            name: 'Hide Claude',
            enabled: true,
            condition: "post.title contains 'claude'",
            action: 'mark',
            defaultAction: 'mark',
            stats: { matched: 4 },
            source: { type: 'local' },
          },
        ],
        getActiveTabInfo: async () => ({ platform: 'hackernews', url: 'https://news.ycombinator.com/news' }),
        collectSamples: async () => ({
          platform: 'hackernews',
          samples,
          origin: 'multipage',
          liveCount: 0,
          multipageCount: samples.length,
          pagesFetched: [1, 2, 3],
          listing: '/news',
          totalCount: samples.length,
        }),
      },
    })

    expect(evalCallCount).toBe(1)
    expect(result.cards).toHaveLength(1)
    expect(result.cards[0]).toMatchObject({ kind: 'rule', mode: 'update', targetId: 'rule_hn_existing' })
    expect(result.steps).toHaveLength(4)
    expect(result.steps.every((s) => s.status === 'done')).toBe(true)
    expect(result.samplePools.hackernews?.totalCount).toBe(4)
    expect(stepSnapshots.length).toBeGreaterThanOrEqual(4)
  })
})
