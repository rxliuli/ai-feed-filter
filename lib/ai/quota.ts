import type { AiCreditUsageInfo, AiUsageInfo } from './types'

export const AI_CREDIT_BASE_PER_POST = 2
export const AI_CREDIT_PER_TOPIC = 1
export const FREE_DAILY_AI_CREDITS = 3_000
export const PRO_DAILY_AI_CREDITS = 30_000

/**
 * Internal credit cost per classified post (`2 + activeTopics`).
 * Matches the server's `calculatePostCreditCost` formula so UI estimates and local
 * quota short-circuiting stay in lockstep with filter-server.
 */
export function getPostCreditCost(
  topicCount: number,
  baseCostPerPost: number = AI_CREDIT_BASE_PER_POST,
  costPerTopic: number = AI_CREDIT_PER_TOPIC,
): number {
  return baseCostPerPost + Math.max(1, topicCount) * costPerTopic
}

/**
 * Resolve authoritative credit usage from a server/cached `AiUsageInfo`, gracefully
 * falling back to 1-topic-equivalent conversion for legacy cached payloads without `credits`.
 */
export function resolveAiCreditUsage(
  usage?: AiUsageInfo | null,
  fallbackLimitCredits: number = FREE_DAILY_AI_CREDITS,
): AiCreditUsageInfo {
  if (usage?.credits) {
    const baseCostPerPost = usage.credits.baseCostPerPost ?? AI_CREDIT_BASE_PER_POST
    const costPerTopic = usage.credits.costPerTopic ?? AI_CREDIT_PER_TOPIC
    const limit = Math.max(0, Math.floor(usage.credits.limit))
    const used = Math.max(0, Math.min(limit, Math.floor(usage.credits.used)))
    const remaining = Math.max(0, Math.min(limit, Math.floor(usage.credits.remaining)))
    return { used, limit, remaining, baseCostPerPost, costPerTopic }
  }

  const singleTopicCost = getPostCreditCost(1)
  if (usage) {
    const limit = Math.max(0, Math.floor(usage.limit)) * singleTopicCost
    const remaining = Math.max(0, Math.floor(usage.remaining)) * singleTopicCost
    const used = Math.max(0, Math.min(limit, Math.floor(usage.used) * singleTopicCost))
    return {
      used,
      limit,
      remaining,
      baseCostPerPost: AI_CREDIT_BASE_PER_POST,
      costPerTopic: AI_CREDIT_PER_TOPIC,
    }
  }

  const safeLimit = Math.max(0, Math.floor(fallbackLimitCredits))
  return {
    used: 0,
    limit: safeLimit,
    remaining: safeLimit,
    baseCostPerPost: AI_CREDIT_BASE_PER_POST,
    costPerTopic: AI_CREDIT_PER_TOPIC,
  }
}

export function estimatePostsFromCredits(
  credits: number,
  topicCount: number,
  baseCostPerPost: number = AI_CREDIT_BASE_PER_POST,
  costPerTopic: number = AI_CREDIT_PER_TOPIC,
): number {
  const cost = getPostCreditCost(topicCount, baseCostPerPost, costPerTopic)
  if (cost <= 0) return 0
  return Math.floor(Math.max(0, credits) / cost)
}

export function getAiUsagePercent(
  usage?: AiUsageInfo | null,
  fallbackLimitCredits: number = FREE_DAILY_AI_CREDITS,
): number {
  const credits = resolveAiCreditUsage(usage, fallbackLimitCredits)
  if (credits.limit <= 0) return 0
  const minPostCost = getPostCreditCost(1, credits.baseCostPerPost, credits.costPerTopic)
  if (credits.remaining < minPostCost) return 100
  const raw = Math.round((credits.used / credits.limit) * 100)
  return Math.max(0, Math.min(99, raw))
}

export function isQuotaExhaustedForTopics(usage: AiUsageInfo | null | undefined, topicCount: number): boolean {
  if (!usage) return false
  const credits = resolveAiCreditUsage(usage)
  return credits.remaining < getPostCreditCost(topicCount, credits.baseCostPerPost, credits.costPerTopic)
}
